import { Buffer } from 'node:buffer'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import type { IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { StudioError } from './errors.ts'

/** Redirect hops a guarded image download may follow before it is refused. */
export const MAX_IMAGE_REDIRECTS = 5

function ipv4Blocked(parts: readonly number[]): boolean {
  const [a, b] = parts as [number, number, number, number]
  if (a === 0) return true // 0.0.0.0/8 "this network"
  if (a === 10) return true // 10/8 private
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local, includes cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16/12 private
  if (a === 192 && b === 168) return true // 192.168/16 private
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64/10 carrier-grade NAT
  if (a === 192 && b === 0 && parts[2] === 0) return true // 192.0.0/24 protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18/15 benchmarking
  if (a >= 224) return true // multicast, reserved, broadcast
  return false
}

/** Expand an IPv6 literal into its eight 16-bit groups, or undefined when malformed. */
function ipv6Groups(address: string): number[] | undefined {
  let text = address
  const zoneAt = text.indexOf('%')
  if (zoneAt !== -1) text = text.slice(0, zoneAt)
  const halves = text.split('::')
  if (halves.length > 2) return undefined
  const parse = (part: string): number[] | undefined => {
    if (part === '') return []
    const groups: number[] = []
    for (const piece of part.split(':')) {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(piece)) {
        const octets = piece.split('.').map(Number)
        if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return undefined
        groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!)
        continue
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return undefined
      groups.push(parseInt(piece, 16))
    }
    return groups
  }
  const head = parse(halves[0]!)
  const tail = halves.length === 2 ? parse(halves[1]!) : []
  if (head === undefined || tail === undefined) return undefined
  if (halves.length === 1) return head.length === 8 ? head : undefined
  const missing = 8 - head.length - tail.length
  if (missing < 0) return undefined
  return [...head, ...Array<number>(missing).fill(0), ...tail]
}

function ipv6Blocked(groups: readonly number[]): boolean {
  const [g0, g1] = groups as number[] as [number, number]
  const allZeroPrefix = groups.slice(0, 5).every(group => group === 0)
  if (allZeroPrefix && g1 === 0) return true // :: unspecified and ::1 loopback
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge the embedded address.
  if (allZeroPrefix && g1 === 0xffff) {
    return ipv4Blocked([
      groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff,
    ])
  }
  if ((g0 & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfec0) return true // fec0::/10 deprecated site-local
  if ((g0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (g0 === 0x64 && g1 === 0xff9b) return true // 64:ff9b::/96 NAT64
  if (g0 === 0x2001 && g1 === 0x0db8) return true // documentation range
  return false
}

/** True for loopback, LAN, link-local, CGNAT, multicast and other non-public addresses. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    const parts = address.split('.').map(Number)
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
    return ipv4Blocked(parts)
  }
  if (family === 6) {
    const groups = ipv6Groups(address)
    return groups === undefined ? true : ipv6Blocked(groups)
  }
  // Not an IP literal at all: treat as unsafe rather than guess.
  return true
}

function privateAddressError(host: string): StudioError {
  return new StudioError(
    'PRIVATE_IMAGE_URL',
    `Refusing to download an image from a private, loopback, or reserved address (${host}). `
    + 'Enable allowPrivateImageDownloads for this provider only when a local image service is intended.',
    403,
  )
}

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '')
}

function assertDownloadUrl(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Image URL must use HTTP or HTTPS.', 422)
  }
  if (url.username || url.password) {
    throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Image URL cannot embed credentials.', 422)
  }
}

export interface ResolvedAddress {
  address: string
  family: number
}

/** How names are resolved. Injectable so tests can model a rebinding resolver. */
export type AddressLookup = (hostname: string, options: { all: true; verbatim: true }) => Promise<ResolvedAddress[]>

const systemAddressLookup: AddressLookup = async (hostname, options) => {
  const answers = await lookup(hostname, options)
  return answers.map(answer => ({ address: answer.address, family: answer.family }))
}

export interface ResolveOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

/** The resolver itself cannot be cancelled; stop awaiting it and always remove listeners. */
async function resolveWithDeadline(
  hostname: string,
  lookupImpl: AddressLookup,
  options: ResolveOptions,
): Promise<ResolvedAddress[]> {
  options.signal?.throwIfAborted()
  let onAbort: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancellation = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(options.signal?.reason ?? new DOMException('The operation was cancelled.', 'AbortError'))
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => reject(new DOMException('Image URL resolution timed out.', 'TimeoutError')), options.timeoutMs)
    }
  })
  try {
    return await Promise.race([
      Promise.resolve().then(() => lookupImpl(hostname, { all: true, verbatim: true })),
      cancellation,
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort) options.signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Resolve a download target and decide which addresses may be connected to.
 *
 * The returned list is the *only* set a connection may use: the caller passes it to
 * `createPinnedLookup`, so the address that was checked is the address actually dialed.
 * There is deliberately no second DNS lookup between validation and connect, which is the
 * DNS-rebinding window a check-then-fetch design leaves open.
 */
export async function resolveValidatedAddresses(
  hostname: string,
  allowPrivate: boolean,
  lookupImpl: AddressLookup = systemAddressLookup,
  options: ResolveOptions = {},
): Promise<ResolvedAddress[]> {
  const host = stripBrackets(hostname)
  options.signal?.throwIfAborted()
  const literalFamily = isIP(host)
  if (literalFamily !== 0) {
    if (!allowPrivate && isPrivateAddress(host)) throw privateAddressError(host)
    return [{ address: host, family: literalFamily }]
  }
  let addresses: ResolvedAddress[]
  try {
    addresses = await resolveWithDeadline(host, lookupImpl, options)
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason ?? new DOMException('The operation was cancelled.', 'AbortError')
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new StudioError('UPSTREAM_TIMEOUT', 'Image URL resolution timed out.', 408, { cause: error })
    }
    throw new StudioError('UPSTREAM_REQUEST_FAILED', `Image URL host could not be resolved: ${host}.`, 502, { cause: error })
  }
  if (addresses.length === 0) {
    throw new StudioError('UPSTREAM_REQUEST_FAILED', `Image URL host did not resolve: ${host}.`, 502)
  }
  // Any non-public answer refuses the download: a DNS record set mixing public and private
  // entries would otherwise let a connection land on whichever entry the socket picks.
  if (!allowPrivate) {
    for (const entry of addresses) {
      if (isPrivateAddress(entry.address)) throw privateAddressError(host)
    }
  }
  return addresses
}

/** The `lookup` hook shape node:net passes to a socket while connecting. */
export type PinnedLookup = (
  hostname: string,
  options: { family?: number | 'IPv4' | 'IPv6'; all?: boolean },
  callback: (error: NodeJS.ErrnoException | null, address: string | ResolvedAddress[], family?: number) => void,
) => void

/**
 * A `node:net` lookup callback that only ever answers with already-validated addresses.
 * Node calls it while connecting, and it never consults DNS itself, so a resolver that
 * answers differently on the second query cannot redirect the connection.
 */
export function createPinnedLookup(addresses: ResolvedAddress[]): PinnedLookup {
  return (_hostname, options, callback) => {
    const family = typeof options.family === 'number'
      ? options.family
      : options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : undefined
    const candidates = family === undefined
      ? addresses
      : addresses.filter(entry => entry.family === family)
    if (candidates.length === 0) {
      // Node's lookup callback types require an address slot even on failure.
      ;(callback as (error: NodeJS.ErrnoException) => void)(
        Object.assign(new Error('No validated address is available for this host.'), { code: 'ENOTFOUND' }),
      )
      return
    }
    if (options.all) callback(null, candidates.map(entry => ({ ...entry })))
    else callback(null, candidates[0]!.address, candidates[0]!.family)
  }
}

export interface ImageHopOptions {
  /** Provider opt-in for loopback/LAN downloads. */
  allowPrivate: boolean
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal
  /** Test hook: replaces DNS resolution while keeping the pinned-connection guarantee. */
  lookupImpl?: AddressLookup
}

export interface ImageHopResult {
  status: number
  location?: string
  contentType?: string
  bytes: Uint8Array
}

async function readNodeStreamLimited(response: IncomingMessage, cap: number, strict: boolean): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for await (const chunk of response) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      total += bytes.byteLength
      if (total > cap) {
        if (strict) throw new StudioError('RESPONSE_TOO_LARGE', `Provider response exceeds the ${cap}-byte limit.`, 413)
        chunks.push(bytes.subarray(0, bytes.byteLength - (total - cap)))
        total = cap
        break
      }
      chunks.push(bytes)
    }
  } finally {
    response.destroy()
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

/**
 * One guarded, unredirected image GET.
 *
 * DNS answers are validated once per hop and the connection is pinned to exactly those
 * addresses through node:http(s)'s `lookup` hook; TLS still verifies the certificate against
 * the URL hostname because the real hostname (not the IP) is used for Host/SNI. Response size
 * limits, the per-download timeout, abort propagation and redirect handling are preserved
 * from the previous fetch-based downloader; redirects are not followed here, the caller
 * re-runs this function per hop so every hop is validated again.
 */
export async function requestImageHop(url: URL, options: ImageHopOptions): Promise<ImageHopResult> {
  assertDownloadUrl(url)
  options.signal?.throwIfAborted()
  const hostname = stripBrackets(url.hostname)
  const addresses = await resolveValidatedAddresses(hostname, options.allowPrivate, options.lookupImpl, {
    ...options.signal !== undefined ? { signal: options.signal } : {},
    timeoutMs: options.timeoutMs,
  })
  options.signal?.throwIfAborted()
  const transport = url.protocol === 'https:' ? https : http
  return await new Promise<ImageHopResult>((resolve, reject) => {
    let settled = false
    let timedOut = false
    const request = transport.request({
      protocol: url.protocol,
      // Keep the URL hostname: node sets Host/SNI and checks the certificate against it,
      // while `lookup` returns only the validated address the socket may use.
      hostname,
      port: url.port || undefined,
      path: `${url.pathname || '/'}${url.search}`,
      method: 'GET',
      headers: { accept: '*/*' },
      lookup: createPinnedLookup(addresses),
      signal: options.signal,
    })
    const timer = setTimeout(() => {
      timedOut = true
      request.destroy(new Error('Image download timed out.'))
    }, options.timeoutMs)
    const finish = (action: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      action()
    }
    const fail = (error: unknown): void => finish(() => reject(error))
    const succeed = (value: ImageHopResult): void => finish(() => resolve(value))
    request.on('error', error => {
      if (timedOut) fail(new StudioError('UPSTREAM_TIMEOUT', `Image download exceeded ${options.timeoutMs} ms.`, 408, { cause: error }))
      else if (options.signal?.aborted) fail(options.signal.reason ?? new DOMException('The operation was cancelled.', 'AbortError'))
      else fail(error)
    })
    request.on('response', response => {
      const status = response.statusCode ?? 0
      const headers = response.headers
      if (status >= 300 && status < 400) {
        const location = typeof headers.location === 'string' ? headers.location : undefined
        // Redirect bodies are not needed. Destroy instead of resume(): a malicious target
        // can otherwise stream forever after this hop has already returned.
        response.destroy()
        response.on('error', () => undefined)
        succeed({ status, ...location !== undefined ? { location } : {}, bytes: new Uint8Array() })
        return
      }
      const declared = Number(headers['content-length'])
      if (status < 400 && Number.isFinite(declared) && declared > options.maxBytes) {
        response.destroy()
        fail(new StudioError('RESPONSE_TOO_LARGE', `Provider response exceeds the ${options.maxBytes}-byte limit.`, 413))
        return
      }
      void (async () => {
        try {
          // Error bodies are diagnostic only and are truncated, exactly like the previous
          // fetch downloader; successful bodies stay strictly bounded by maxBytes.
          const bytes = status >= 400
            ? await readNodeStreamLimited(response, Math.min(options.maxBytes, 64 * 1024), false)
            : await readNodeStreamLimited(response, options.maxBytes, true)
          succeed({
            status,
            bytes,
            ...typeof headers['content-type'] === 'string' ? { contentType: headers['content-type'] } : {},
          })
        } catch (error) {
          if (options.signal?.aborted) fail(options.signal.reason ?? new DOMException('The operation was cancelled.', 'AbortError'))
          else if (timedOut) fail(new StudioError('UPSTREAM_TIMEOUT', `Image download exceeded ${options.timeoutMs} ms.`, 408, { cause: error }))
          else fail(error)
        }
      })()
    })
    request.end()
  })
}

/**
 * Refuse a provider-returned image URL that resolves to a non-public address.
 * Every redirect hop passes through here again, so a public URL cannot bounce to loopback.
 */
export async function assertPublicDownloadTarget(url: URL, allowPrivate: boolean, lookupImpl?: AddressLookup): Promise<void> {
  if (allowPrivate) {
    assertDownloadUrl(url)
    return
  }
  assertDownloadUrl(url)
  await resolveValidatedAddresses(stripBrackets(url.hostname), false, lookupImpl)
}
