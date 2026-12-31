import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import type {
  GenerateRequest,
  GenerationResult,
  ImageAttachmentRef,
  ModelConfig,
  ParameterValue,
  ProviderConfig,
  ReferenceInput,
  ResolvedReference,
} from '../shared/types.ts'
import type { AttachmentService, SessionHandle } from './context.ts'
import { invariant, sanitizeDiagnostic, StudioError } from './errors.ts'
import {
  decodeBase64,
  decodeDataUrl,
  detectImage,
  MAX_IMAGE_BYTES,
  MAX_IMAGES_PER_RESPONSE,
  MAX_RESPONSE_BYTES,
} from './image.ts'
import { dataPathSegments, getDataPath, setDataPath } from './paths.ts'
import { ConfirmationLedger, requestFingerprint } from './confirm.ts'
import {
  assertPublicDownloadTarget,
  MAX_IMAGE_REDIRECTS,
  requestImageHop,
  type AddressLookup,
} from './network.ts'
import { readSessionImages } from './session.ts'
import { Store } from './store.ts'
import { applyApiFields, isRecord, objectInput, validateParams } from './validation.ts'
import {
  asResponseText,
  extractMarkdownImageUrls,
  flattenQuery,
  renderTemplate,
  renderTemplateString,
  type TemplateVariables,
} from './template.ts'

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_PROVIDER_REDIRECTS = 5
const MAX_REFERENCES = 20
const DEFAULT_MULTI_REFERENCES = 16

export interface ImageGeneratorOptions {
  maxImageBytes?: number
  /** Injected fetch: provider calls, and (for test doubles) image downloads, use it. */
  fetchImpl?: typeof fetch
  /** Test hook for the pinned image downloader's DNS resolution. */
  lookupImpl?: AddressLookup
  /** Enforce the `always` autonomy policy with one-time confirmation tokens. */
  confirmations?: ConfirmationLedger
}

export interface GenerateOptions {
  session?: SessionHandle
  signal?: AbortSignal
}

interface ProviderResponse {
  bytes: Uint8Array
  contentType: string
}

interface DownloadHop {
  status: number
  location?: string
  bytes: Uint8Array
}

function shortString(value: unknown, label: string, max = 512): string {
  invariant(typeof value === 'string' && value.trim().length > 0 && value.length <= max, 'INVALID_INPUT', `${label} is invalid.`)
  return value.trim()
}

function normalizeReference(input: unknown): ReferenceInput {
  const value = objectInput(input, 'Reference')
  const role = value.role === undefined ? undefined : shortString(value.role, 'Reference role', 256)
  switch (value.type) {
    case 'latest': return { type: 'latest', ...role ? { role } : {} }
    case 'message':
      return {
        type: 'message', messageId: shortString(value.messageId, 'messageId'),
        ...value.attachmentId !== undefined ? { attachmentId: shortString(value.attachmentId, 'attachmentId') } : {},
        ...role ? { role } : {},
      }
    case 'gallery': return { type: 'gallery', id: shortString(value.id, 'Gallery id'), ...role ? { role } : {} }
    case 'upload': {
      const name = shortString(value.name, 'Upload name', 255)
      invariant(!/[/\\\u0000]/.test(name), 'INVALID_INPUT', 'Upload name must be a display filename, not a path.')
      return {
        type: 'upload', name,
        mediaType: shortString(value.mediaType, 'Upload mediaType', 128).toLowerCase(),
        data: shortString(value.data, 'Upload data', Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4096),
        ...role ? { role } : {},
      }
    }
    default: throw new StudioError('INVALID_REFERENCE', 'Reference type must be latest, message, gallery, or upload.')
  }
}

export function normalizeGenerateRequest(input: unknown, forcedSource?: 'chat' | 'studio'): GenerateRequest {
  const value = objectInput(input, 'Generate request')
  const source = forcedSource ?? value.source
  invariant(source === 'chat' || source === 'studio', 'INVALID_INPUT', 'Generation source must be chat or studio.')
  const prompt = value.prompt
  invariant(typeof prompt === 'string' && prompt.trim().length > 0 && prompt.length <= 32_768,
    'INVALID_INPUT', 'prompt must be a non-empty string of at most 32768 characters.')
  const references = value.references === undefined ? [] : value.references
  invariant(Array.isArray(references) && references.length <= MAX_REFERENCES, 'INVALID_REFERENCE', `At most ${MAX_REFERENCES} references are allowed.`)
  const normalizedReferences = references.map(normalizeReference)
  for (const reference of normalizedReferences) {
    if (source === 'chat') invariant(reference.type !== 'upload', 'UPLOAD_NOT_ALLOWED_FOR_AI', 'AI generation cannot upload arbitrary data; use session or gallery references.', 403)
    else invariant(reference.type === 'gallery' || reference.type === 'upload', 'INVALID_REFERENCE', 'Manual HTTP generation accepts only gallery or upload references.')
  }
  if (value.params !== undefined) objectInput(value.params, 'params')
  return {
    ...value.modelId !== undefined ? { modelId: shortString(value.modelId, 'modelId', 128) } : {},
    prompt,
    ...value.params !== undefined ? { params: value.params as Record<string, ParameterValue> } : {},
    references: normalizedReferences,
    source,
    ...value.sessionId !== undefined ? { sessionId: shortString(value.sessionId, 'sessionId', 512) } : {},
    ...value.confirmationToken !== undefined
      ? { confirmationToken: shortString(value.confirmationToken, 'confirmationToken', 256) }
      : {},
  }
}

function providerSecrets(provider: ProviderConfig): string[] {
  return [provider.apiKey ?? '', ...Object.values(provider.headers ?? {})].filter(value => value.length > 0)
}

function endpointUrl(provider: ProviderConfig, endpoint: string | undefined): URL {
  if (endpoint && /^https?:\/\//i.test(endpoint)) {
    const absolute = new URL(endpoint)
    invariant(!absolute.username && !absolute.password, 'INVALID_MODEL', 'Provider endpoints cannot contain credentials.', 500)
    return absolute
  }
  const base = new URL(provider.baseUrl)
  const suffix = new URL(endpoint || '/', 'http://image-studio.invalid')
  base.pathname = `${base.pathname.replace(/\/+$/, '')}/${suffix.pathname.replace(/^\/+/, '')}`.replace(/\/{2,}/g, '/')
  if (suffix.search) base.search = suffix.search
  return base
}

function applyAuthentication(provider: ProviderConfig, url: URL, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(provider.headers ?? {})) headers[name] = value
  if (!provider.apiKey) return
  if (provider.authIn === 'query') url.searchParams.set(provider.authQueryName || 'key', provider.apiKey)
  else {
    const scheme = provider.authScheme ?? 'Bearer'
    headers[provider.authHeader || 'Authorization'] = scheme ? `${scheme} ${provider.apiKey}` : provider.apiKey
  }
}

function diagnostic(bytes: Uint8Array, provider: ProviderConfig): string {
  const text = Buffer.from(bytes).toString('utf8')
  let detail = ''
  try {
    const value = JSON.parse(text)
    if (isRecord(value)) {
      const error = isRecord(value.error) ? value.error : value
      if (typeof error.message === 'string') detail = error.message
    }
  } catch {
    if (text.length <= 64_000) detail = text
  }
  return sanitizeDiagnostic(detail, providerSecrets(provider))
}

async function readLimited(response: Response, maximum: number): Promise<Uint8Array> {
  const rawDeclared = response.headers.get('content-length')
  const declared = rawDeclared === null || rawDeclared.trim() === '' ? NaN : Number(rawDeclared)
  if (Number.isFinite(declared) && declared > maximum) {
    // Cancel without awaiting a producer that may never settle.
    const body = response.body
    if (body) {
      try { void Promise.resolve(body.cancel()).catch(() => undefined) } catch { /* Some implementations throw synchronously. */ }
    }
    throw new StudioError('RESPONSE_TOO_LARGE', `Provider response exceeds the ${maximum}-byte limit.`, 413)
  }
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maximum) {
        await reader.cancel().catch(() => undefined)
        throw new StudioError('RESPONSE_TOO_LARGE', `Provider response exceeds the ${maximum}-byte limit.`, 413)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength }
  return result
}

function redirectedRequest(init: RequestInit, from: URL, to: URL, status: number): RequestInit {
  const sameOrigin = from.origin === to.origin
  const headers = new Headers(init.headers)
  if (!sameOrigin) {
    // Provider credentials live in configured headers (and may use any custom name), so a
    // cross-origin hop is allowlisted rather than trying to enumerate every auth header.
    for (const name of [...headers.keys()]) {
      if (name.toLowerCase() !== 'accept' && name.toLowerCase() !== 'content-type') headers.delete(name)
    }
  }
  const method = (init.method ?? 'GET').toUpperCase()
  const rewriteToGet = status === 303 && method !== 'GET' && method !== 'HEAD'
    || (status === 301 || status === 302) && method === 'POST'
  const next: RequestInit = { ...init, headers }
  if (rewriteToGet) {
    next.method = 'GET'
    delete next.body
    // A bodyless request must not advertise the discarded JSON/multipart representation.
    headers.delete('content-type')
  }
  return next
}

async function fetchBytes(
  fetchImpl: typeof fetch,
  url: URL,
  init: RequestInit,
  provider: ProviderConfig,
  signal: AbortSignal | undefined,
  maximum: number,
): Promise<ProviderResponse> {
  const controller = new AbortController()
  let timedOut = false
  const timeoutMs = provider.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort(new DOMException('Provider request timed out.', 'TimeoutError')) }, timeoutMs)
  try {
    let currentUrl = url
    let currentInit: RequestInit = { ...init, redirect: 'manual' }
    for (let hop = 0; ; hop += 1) {
      controller.signal.throwIfAborted()
      const response = await fetchImpl(currentUrl, { ...currentInit, signal: controller.signal, redirect: 'manual' })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => undefined)
        if (location === null) {
          throw new StudioError('PROVIDER_HTTP_ERROR', `Provider request failed with HTTP ${response.status}.`, 502)
        }
        if (hop >= MAX_PROVIDER_REDIRECTS) {
          throw new StudioError('PROVIDER_REDIRECT_LIMIT', `Provider request exceeded ${MAX_PROVIDER_REDIRECTS} redirects.`, 502)
        }
        let next: URL
        try { next = new URL(location, currentUrl) } catch {
          throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider redirected to an invalid URL.', 422)
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider redirect must use HTTP or HTTPS.', 422)
        }
        if (next.username || next.password) {
          throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider redirect cannot embed credentials.', 422)
        }
        // Response-controlled cross-origin redirects are an SSRF primitive. Unlike the
        // configured endpoint, Location is not a trusted operator decision: refuse the hop
        // rather than trying to pin the Host's fetch connection to a second DNS validation.
        // This also prevents 307/308 from forwarding prompts, reference bytes and bodies.
        invariant(next.origin === currentUrl.origin, 'CROSS_ORIGIN_REDIRECT',
          'Provider redirected to a different origin; the request was refused to protect credentials and request data.', 422)
        currentInit = redirectedRequest(currentInit, currentUrl, next, response.status)
        currentUrl = next
        continue
      }
      if (!response.ok) {
        const body = await readLimited(response, 64 * 1024).catch(() => new Uint8Array())
        const detail = diagnostic(body, provider)
        throw new StudioError('PROVIDER_HTTP_ERROR', `Provider request failed with HTTP ${response.status}.${detail ? ` ${detail}` : ''}`, 502)
      }
      return { bytes: await readLimited(response, maximum), contentType: response.headers.get('content-type') ?? '' }
    }
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was cancelled.', 'AbortError')
    if (timedOut) throw new StudioError('UPSTREAM_TIMEOUT', `Provider request exceeded ${timeoutMs} ms.`, 408, { cause: error })
    if (error instanceof StudioError) throw error
    throw new StudioError('UPSTREAM_REQUEST_FAILED', 'Could not reach the image provider. No credentials or response details were exposed.', 502, { cause: error })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function parseJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(Buffer.from(bytes).toString('utf8')) } catch (error) {
    throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider returned malformed JSON.', 422, { cause: error })
  }
}

function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (milliseconds <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, milliseconds)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(signal?.reason ?? new DOMException('The operation was cancelled.', 'AbortError'))
    }
    function done() {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

function pathFrom(item: unknown, root: unknown, configured: string | undefined, fallbacks: string[]): unknown {
  if (configured) {
    if (configured.startsWith('$.')) return getDataPath(root, configured)
    const local = getDataPath(item, configured)
    return local === undefined ? getDataPath(root, configured) : local
  }
  for (const path of fallbacks) {
    const value = getDataPath(item, path)
    if (value !== undefined) return value
  }
  return undefined
}

function responseCandidates(payload: unknown, model: ModelConfig): Array<string | Uint8Array> {
  const response = model.response ?? {}
  if (response.type === 'markdown') {
    const source = response.imagesPath ? getDataPath(payload, response.imagesPath)
      : response.urlPath ? getDataPath(payload, response.urlPath) : payload
    return extractMarkdownImageUrls(asResponseText(source))
  }
  let items: unknown
  if (response.imagesPath) items = getDataPath(payload, response.imagesPath)
  else if (!response.urlPath && !response.base64Path) items = getDataPath(payload, 'data')
  if (items === undefined && (response.urlPath || response.base64Path)) items = payload
  invariant(items !== undefined && items !== null, 'INVALID_PROVIDER_RESPONSE', 'Provider response did not contain the configured image collection.', 422)
  const list = Array.isArray(items) ? items : [items]
  invariant(list.length > 0 && list.length <= MAX_IMAGES_PER_RESPONSE, 'INVALID_PROVIDER_RESPONSE', `Provider must return between 1 and ${MAX_IMAGES_PER_RESPONSE} images.`, 422)
  return list.map(item => {
    if (typeof item === 'string') return item
    invariant(isRecord(item), 'INVALID_PROVIDER_RESPONSE', 'Provider image entry must be a string or object.', 422)
    const url = pathFrom(item, payload, response.urlPath, ['url', 'image_url', 'imageUrl'])
    if (typeof url === 'string') return url
    const base64 = pathFrom(item, payload, response.base64Path, ['b64_json', 'base64', 'image'])
    if (typeof base64 === 'string') return base64
    throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider image entry had neither a URL nor Base64 data.', 422)
  })
}

function encodedReferences(model: ModelConfig, references: ResolvedReference[]): { first: unknown; all: unknown[] } {
  const mode = model.reference.mode
  const all = references.map(reference => {
    const base64 = Buffer.from(reference.data).toString('base64')
    const dataUrl = `data:${reference.mediaType};base64,${base64}`
    if (mode === 'data-url') return dataUrl
    if (mode === 'base64') return base64
    if (mode === 'image-url-objects') return { image_url: dataUrl }
    return dataUrl
  })
  return { first: all[0], all }
}

function formBody(fields: Record<string, unknown>, model: ModelConfig, references: ResolvedReference[]): FormData {
  const form = new FormData()
  const query = flattenQuery(fields)
  for (const [name, value] of query) form.append(name, value)
  const field = model.reference.field || (model.reference.multiple ? 'image[]' : 'image')
  for (const reference of references) {
    const copy = new Uint8Array(reference.data)
    form.append(field, new Blob([copy], { type: reference.mediaType }), reference.name)
  }
  return form
}

function safeJobId(value: unknown): string | number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined
  }
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return undefined
  // Task ids are opaque scalars, never URLs or path fragments. Reject traversal, controls,
  // absolute URLs and query/fragment delimiters before they reach a URL template.
  return /^[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(value) && !value.includes('..') ? value : undefined
}

function renderPollingUrl(provider: ProviderConfig, template: string, variables: TemplateVariables): URL {
  const rendered = renderTemplateString(template, variables)
  invariant(typeof rendered === 'string' && rendered.length > 0, 'INVALID_MODEL', 'polling.pollUrl did not render to a URL.', 500)
  const url = endpointUrl(provider, rendered)
  // Polling is a provider operation, not an open redirect. A response-controlled jobId must
  // never move the request (and its credentials) to another origin.
  const base = new URL(provider.baseUrl)
  invariant(url.origin === base.origin, 'INVALID_MODEL',
    'Asynchronous polling URL must stay on the configured provider origin.', 422)
  invariant(!url.username && !url.password, 'INVALID_MODEL', 'Polling URL cannot contain credentials.', 500)
  return url
}

function statusIs(value: unknown, accepted: string[]): boolean {
  return accepted.some(item => item.toLocaleLowerCase() === String(value ?? '').toLocaleLowerCase())
}

export class ImageGenerator {
  private readonly store: Store
  private readonly attachments?: AttachmentService
  private readonly maxImageBytes: number
  private readonly fetchImpl: typeof fetch
  /** Present only when a test injects fetch; then image downloads keep using that double. */
  private readonly injectedFetch?: typeof fetch
  private readonly lookupImpl?: AddressLookup
  private readonly confirmations?: ConfirmationLedger

  constructor(store: Store, attachments?: AttachmentService, options: ImageGeneratorOptions = {}) {
    this.store = store
    this.attachments = attachments
    this.maxImageBytes = options.maxImageBytes ?? MAX_IMAGE_BYTES
    this.injectedFetch = options.fetchImpl
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.lookupImpl = options.lookupImpl
    this.confirmations = options.confirmations
    invariant(typeof this.fetchImpl === 'function', 'FETCH_UNAVAILABLE', 'This Node runtime does not provide fetch.', 500)
  }

  async generate(input: GenerateRequest, options: GenerateOptions = {}): Promise<GenerationResult> {
    const request = normalizeGenerateRequest(input, input.source)
    const { settings, revision } = this.store.getSettingsSnapshot()
    const modelId = request.modelId ?? settings.defaultModelId
    invariant(modelId, 'MODEL_NOT_CONFIGURED', 'Select a model or configure a default model first.', 409)
    const model = settings.models.find(item => item.id === modelId)
    invariant(model && model.enabled, 'MODEL_NOT_FOUND', 'The selected enabled model was not found.', 404)
    const provider = settings.providers.find(item => item.id === model.providerId)
    invariant(provider && provider.enabled, 'PROVIDER_NOT_FOUND', 'The selected enabled provider was not found.', 404)
    if (request.source === 'chat') invariant(this.attachments, 'ATTACHMENTS_UNAVAILABLE', 'DSH attachment storage is unavailable.', 503)
    const params = validateParams(model, request.params)
    const referenceLimit = model.reference.maxImages ?? (model.reference.multiple === true ? DEFAULT_MULTI_REFERENCES : 1)
    invariant((request.references ?? []).length <= referenceLimit, 'TOO_MANY_REFERENCES',
      `At most ${referenceLimit} logical reference(s) are allowed before expanding message images.`)
    const references = await this.resolveReferences(request.references ?? [], request.source, options.session, options.signal, referenceLimit)
    if (references.length && model.reference.mode === 'none') throw new StudioError('REFERENCES_UNSUPPORTED', 'This model does not accept reference images.')
    if (references.length && model.reference.mode === 'multipart' && model.method === 'GET') {
      throw new StudioError('INVALID_MODEL', 'Multipart references cannot be used with GET.', 500)
    }
    // Validate the final configuration version immediately before any paid request. Settings
    // changes while references were being read invalidate the snapshot, even on the studio path.
    this.assertSettingsRevision(revision)
    // Fail an invalid polling target before the create request can incur a charge.
    if (model.polling) renderPollingUrl(provider, model.polling.pollUrl, { model: model.remoteName, prompt: request.prompt, params, jobId: 'preflight' })
    // The `always` policy guards only the AI tool path: a human using the Web studio already
    // performed the confirmation by pressing Generate, so the studio must never be blocked by
    // a token challenge it cannot answer.
    if (settings.autonomy === 'always' && this.confirmations && request.source === 'chat') {
      const fingerprint = requestFingerprint(request, {
        modelId: model.id, providerId: provider.id, params, configVersion: revision, resolvedReferences: references,
      })
      const sessionId = request.sessionId ?? options.session?.id
      if (request.confirmationToken === undefined) {
        const { token, expiresAt } = this.confirmations.issue({
          fingerprint, ...sessionId !== undefined ? { sessionId } : {},
        })
        const referenceSummary = references.length
          ? references.map(reference => `${reference.label} (sha256:${createHash('sha256').update(reference.data).digest('hex').slice(0, 12)})`).join('; ')
          : 'none'
        throw new StudioError(
          'CONFIRMATION_REQUIRED',
          `The "always" confirmation policy is active: no image was generated and no provider was called. `
          + `Show the user the exact prompt, model, parameters and references, and ask for explicit approval. `
          + `Resolved references: ${referenceSummary}. `
          + `Only after they clearly agree, call again with the identical arguments plus confirmationToken `
          + `"${token}". The token is single-use and expires at ${new Date(expiresAt).toISOString()}.`,
          409,
        )
      }
      this.confirmations.consume({ token: request.confirmationToken, fingerprint, ...sessionId !== undefined ? { sessionId } : {} })
    }
    const candidates = await this.requestImages(provider, model, request.prompt, params, references, options.signal)
    invariant(candidates.length > 0 && candidates.length <= MAX_IMAGES_PER_RESPONSE,
      'INVALID_PROVIDER_RESPONSE', 'Provider returned no usable images.', 422)
    // Validate every candidate before publishing any of them. A malformed second image must
    // not leave a paid first image hidden behind an overall failure response.
    const prepared: Array<{ data: Uint8Array; mediaType: ImageAttachmentRef['mediaType'] }> = []
    for (const candidate of candidates) {
      options.signal?.throwIfAborted()
      const data = await this.materialize(candidate, provider, options.signal)
      const info = detectImage(data, this.maxImageBytes)
      prepared.push({ data, mediaType: info.mediaType })
    }
    const negativeField = model.fields.find(field => field.key === 'negativePrompt' || field.apiName === 'negative_prompt')
    const negativeValue = negativeField ? params[negativeField.key] : undefined
    const result: GenerationResult = { images: [], modelId: model.id, modelName: model.name, providerName: provider.name }
    const common = {
      prompt: request.prompt,
      ...typeof negativeValue === 'string' ? { negativePrompt: negativeValue } : {},
      provider, model, params, source: request.source,
      sessionId: request.sessionId ?? options.session?.id,
      references: references.map(reference => ({
        type: reference.label.split(':', 1)[0] || 'reference', label: reference.label,
        ...reference.role ? { role: reference.role } : {},
      })),
    }
    const records = await this.store.saveImages(prepared.map(item => ({ ...item, ...common })))
    for (const [index, { data, mediaType }] of prepared.entries()) {
      const record = records[index]!
      let attachment: ImageAttachmentRef | undefined
      if (request.source === 'chat') {
        try {
          attachment = await this.attachments!.saveImage({ data, mediaType, name: record.fileName })
        } catch (error) {
          // The gallery batch is already committed and visible. Never report a bare failure
          // that hides paid images: the user can find them in the gallery before retrying.
          throw new StudioError('ATTACHMENT_SAVE_FAILED',
            'The image(s) were generated and saved to the gallery, but saving the chat attachment failed. Check the gallery before retrying.',
            502, { cause: error })
        }
      }
      result.images.push({ record, ...attachment ? { attachment } : {} })
    }
    return result
  }

  private assertSettingsRevision(expected: number): void {
    invariant(this.store.getSettingsRevision() === expected, 'CONFIGURATION_CHANGED',
      'Image Studio settings changed while this request was being prepared. No provider was called; confirm the updated configuration again.', 409)
  }

  private async resolveReferences(
    references: ReferenceInput[],
    source: 'chat' | 'studio',
    session: SessionHandle | undefined,
    signal: AbortSignal | undefined,
    limit: number,
  ): Promise<ResolvedReference[]> {
    const resolved: ResolvedReference[] = []
    let totalBytes = 0
    for (const reference of references) {
      signal?.throwIfAborted()
      if (reference.type === 'gallery') {
        const record = this.store.getGalleryImage(reference.id)
        const declaredBytes = record.bytes ?? 0
        invariant(declaredBytes > 0 && declaredBytes <= this.maxImageBytes, 'IMAGE_TOO_LARGE',
          'The gallery reference exceeds the per-image byte limit.', 413)
        totalBytes += declaredBytes
        invariant(totalBytes <= MAX_RESPONSE_BYTES, 'REFERENCES_TOO_LARGE', 'Reference images exceed the aggregate byte limit.', 413)
        const { record: current, data } = await this.store.readGalleryReference(reference.id)
        invariant(current.fileName === record.fileName && data.byteLength === declaredBytes,
          'GALLERY_REFERENCE_CHANGED', 'The gallery reference changed while it was being read.', 409)
        resolved.push({ data, mediaType: current.mediaType, name: current.fileName, label: `gallery:${reference.id}`, ...reference.role ? { role: reference.role } : {} })
      } else if (reference.type === 'upload') {
        invariant(source === 'studio', 'UPLOAD_NOT_ALLOWED_FOR_AI', 'Upload references are restricted to manual HTTP generation.', 403)
        const decoded = reference.data.startsWith('data:')
          ? decodeDataUrl(reference.data, this.maxImageBytes)
          : { data: decodeBase64(reference.data, this.maxImageBytes), declaredType: undefined }
        const info = detectImage(decoded.data, this.maxImageBytes)
        invariant(reference.mediaType === info.mediaType && (!decoded.declaredType || decoded.declaredType === info.mediaType),
          'IMAGE_TYPE_MISMATCH', 'Uploaded mediaType does not match the actual image signature.', 422)
        totalBytes += decoded.data.byteLength
        invariant(totalBytes <= MAX_RESPONSE_BYTES, 'REFERENCES_TOO_LARGE', 'Reference images exceed the aggregate byte limit.', 413)
        resolved.push({ data: decoded.data, mediaType: info.mediaType, name: reference.name, label: `upload:${reference.name}`, ...reference.role ? { role: reference.role } : {} })
      } else {
        invariant(source === 'chat' && session && this.attachments, 'SESSION_UNAVAILABLE', 'Session references require an active DSH agent session.', 409)
        const selected = await readSessionImages(session, this.attachments, reference, signal, { maxImages: limit, maxBytes: MAX_RESPONSE_BYTES, maxImageBytes: this.maxImageBytes })
        for (const { entry, data } of selected) {
          signal?.throwIfAborted()
          invariant(resolved.length < limit, 'TOO_MANY_REFERENCES',
            `Expanded session references exceed this model's ${limit}-image limit.`, 413)
          const info = detectImage(data, this.maxImageBytes)
          totalBytes += data.byteLength
          invariant(totalBytes <= MAX_RESPONSE_BYTES, 'REFERENCES_TOO_LARGE', 'Reference images exceed the aggregate byte limit.', 413)
          resolved.push({
            data, mediaType: info.mediaType, name: entry.attachment.name ?? `${entry.info.attachmentId}.png`,
            label: `${reference.type}:${entry.info.messageId}:${entry.info.attachmentId}`,
            ...reference.role ? { role: reference.role } : {},
          })
        }
      }
    }
    return resolved
  }

  private async requestImages(
    provider: ProviderConfig,
    model: ModelConfig,
    prompt: string,
    params: Record<string, ParameterValue>,
    references: ResolvedReference[],
    signal?: AbortSignal,
  ): Promise<Array<string | Uint8Array>> {
    const multipart = references.length > 0 && model.reference.mode === 'multipart'
    // An edit endpoint applies to every reference mode, not only multipart: providers such as
    // SenseNova take JSON image objects on a separate /images/edits path. Selecting it only for
    // multipart sent their edits to the text-to-image endpoint. A configured editEndpoint wins;
    // multipart keeps its documented /images/edits default.
    const editEndpoint = model.reference.editEndpoint || (multipart ? '/images/edits' : undefined)
    const endpoint = references.length > 0 && editEndpoint ? editEndpoint : model.endpoint
    const url = endpointUrl(provider, endpoint)
    const headers: Record<string, string> = {}
    let body: Record<string, unknown>
    const encoded = encodedReferences(model, references)
    const variables: TemplateVariables = {
      model: model.remoteName, prompt, reference: encoded.first, references: encoded.all, params,
    }
    if (provider.protocol === 'http-template' && model.bodyTemplate !== undefined && model.method !== 'GET') {
      const rendered = renderTemplate(model.bodyTemplate, variables)
      invariant(isRecord(rendered), 'INVALID_TEMPLATE', 'Rendered HTTP body must be an object.', 500)
      body = rendered
    } else {
      body = applyApiFields(model, params)
      try {
        setDataPath(body, model.modelField || 'model', model.remoteName)
        setDataPath(body, model.promptField || 'prompt', prompt)
      } catch (error) {
        throw new StudioError('INVALID_MODEL', 'modelField or promptField conflicts with a dynamic parameter path.', 500, { cause: error })
      }
    }
    if (references.length && !multipart) {
      const field = model.reference.field || (model.reference.multiple ? 'images' : 'image')
      const value = model.reference.multiple ? encoded.all : encoded.first
      try { setDataPath(body, field, value) } catch (error) {
        throw new StudioError('INVALID_MODEL', 'reference.field conflicts with the request body.', 500, { cause: error })
      }
    }
    applyAuthentication(provider, url, headers)
    const method = model.method || 'POST'
    const init: RequestInit = { method, headers }
    if (method === 'GET') {
      const query = flattenQuery(body)
      for (const [key, value] of query) url.searchParams.append(key, value)
    } else if (multipart) {
      body = Object.fromEntries(Object.entries(body).filter(([key]) => key !== model.reference.field))
      init.body = formBody(body, model, references)
    } else {
      headers['content-type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const initial = await fetchBytes(this.fetchImpl, url, init, provider, signal,
      model.response?.type === 'binary' && !model.polling ? this.maxImageBytes : MAX_RESPONSE_BYTES)
    if (model.response?.type === 'binary') return [initial.bytes]
    const payload = parseJson(initial.bytes)
    if (!model.polling) return responseCandidates(payload, model)
    return this.pollImages(provider, model, payload, variables, signal)
  }

  private async pollImages(
    provider: ProviderConfig,
    model: ModelConfig,
    initialPayload: unknown,
    variables: TemplateVariables,
    signal?: AbortSignal,
  ): Promise<Array<string | Uint8Array>> {
    const polling = model.polling!
    const maximum = polling.maxWaitMs ?? DEFAULT_TIMEOUT_MS
    const deadline = Date.now() + maximum
    let payload = initialPayload
    // The create response and every poll response may carry the job id at different
    // depths (e.g. `data.task_id` when created, top-level `task_id` when polled).
    // Remember the id from whichever payload supplied it first.
    let rememberedJobId: string | number | undefined
    while (true) {
      signal?.throwIfAborted()
      const status = getDataPath(payload, polling.statusPath)
      if (statusIs(status, polling.successValues)) return responseCandidates(payload, model)
      if (statusIs(status, polling.failureValues)) {
        throw new StudioError('PROVIDER_JOB_FAILED', `Provider reported asynchronous generation failure (${String(status)}).`, 422)
      }
      const discovered = safeJobId(getDataPath(payload, polling.jobIdPath))
      if (discovered !== undefined) rememberedJobId = discovered
      const jobId = rememberedJobId
      invariant(jobId !== undefined,
        'INVALID_PROVIDER_RESPONSE', 'Asynchronous response did not contain a safe job id (use an opaque scalar, not a URL or path).', 422)
      if (Date.now() >= deadline) throw new StudioError('POLL_TIMEOUT', `Asynchronous image generation exceeded ${maximum} ms.`, 408)
      await sleep(Math.min(polling.intervalMs ?? 1000, Math.max(0, deadline - Date.now())), signal)
      const url = renderPollingUrl(provider, polling.pollUrl, { ...variables, jobId })
      const headers: Record<string, string> = {}
      applyAuthentication(provider, url, headers)
      const response = await fetchBytes(this.fetchImpl, url, { method: 'GET', headers }, provider, signal, MAX_RESPONSE_BYTES)
      payload = parseJson(response.bytes)
    }
  }

  private async materialize(candidate: string | Uint8Array, provider: ProviderConfig, signal?: AbortSignal): Promise<Uint8Array> {
    if (candidate instanceof Uint8Array) return candidate
    if (candidate.startsWith('data:')) return decodeDataUrl(candidate, this.maxImageBytes).data
    if (/^https?:\/\//i.test(candidate)) {
      let url: URL
      try { url = new URL(candidate) } catch { throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Provider returned an invalid image URL.', 422) }
      invariant(!url.username && !url.password, 'INVALID_PROVIDER_RESPONSE', 'Image URL cannot embed credentials.', 422)
      // The URL is provider-controlled, so it is followed manually with the guard applied to
      // every hop. `redirect: 'follow'` would let a public URL bounce to loopback or a metadata
      // endpoint, which is exactly the SSRF path this closes.
      const allowPrivate = provider.allowPrivateImageDownloads === true
      for (let hop = 0; hop <= MAX_IMAGE_REDIRECTS; hop += 1) {
        // Never forward provider credentials to a response-controlled URL. The default path
        // validates DNS and pins the connection to the validated address in one step; the
        // injected-fetch path is a test double and keeps the previous fetch semantics.
        const download = this.injectedFetch
          ? await this.fetchRawWithInjectedFetch(url, provider, allowPrivate, signal)
          : await this.fetchRawPinned(url, provider, signal)
        const location = download.location
        if (download.status >= 300 && download.status < 400 && location) {
          if (hop === MAX_IMAGE_REDIRECTS) {
            throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Image download redirected too many times.', 422)
          }
          let next: URL
          try { next = new URL(location, url) } catch {
            throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Image download redirected to an invalid URL.', 422)
          }
          url = next
          continue
        }
        return download.bytes
      }
      throw new StudioError('INVALID_PROVIDER_RESPONSE', 'Image download redirected too many times.', 422)
    }
    return decodeBase64(candidate, this.maxImageBytes)
  }

  private downloadHttpError(provider: ProviderConfig, status: number, bytes: Uint8Array): StudioError {
    const detail = diagnostic(bytes, provider)
    return new StudioError('PROVIDER_HTTP_ERROR', `Image download failed with HTTP ${status}.${detail ? ` ${detail}` : ''}`, 502)
  }

  /**
   * Default image download: node:http(s) with a pinned DNS lookup.
   * `requestImageHop` re-validates and re-pins every redirect hop; this wrapper only turns a
   * non-redirect error status into the same public error the fetch downloader produced.
   */
  private async fetchRawPinned(url: URL, provider: ProviderConfig, signal: AbortSignal | undefined): Promise<DownloadHop> {
    const hop = await requestImageHop(url, {
      allowPrivate: provider.allowPrivateImageDownloads === true,
      timeoutMs: provider.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxBytes: this.maxImageBytes,
      ...signal !== undefined ? { signal } : {},
      ...this.lookupImpl !== undefined ? { lookupImpl: this.lookupImpl } : {},
    })
    if (hop.status >= 300 && hop.status < 400) {
      return { status: hop.status, ...hop.location !== undefined ? { location: hop.location } : {}, bytes: hop.bytes }
    }
    if (hop.status < 200 || hop.status >= 300) throw this.downloadHttpError(provider, hop.status, hop.bytes)
    return { status: hop.status, bytes: hop.bytes }
  }

  /** Injected-fetch download: preserves the previous fetchImpl test-injection semantics. */
  private async fetchRawWithInjectedFetch(
    url: URL,
    provider: ProviderConfig,
    allowPrivate: boolean,
    signal: AbortSignal | undefined,
  ): Promise<DownloadHop> {
    await assertPublicDownloadTarget(url, allowPrivate)
    const fetchImpl = this.injectedFetch!
    const controller = new AbortController()
    let timedOut = false
    const timeoutMs = provider.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const onAbort = () => controller.abort(signal?.reason)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new DOMException('Image download timed out.', 'TimeoutError'))
    }, timeoutMs)
    try {
      const response = await fetchImpl(url, { method: 'GET', headers: {}, signal: controller.signal, redirect: 'manual' })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined)
        const location = response.headers.get('location')
        return { status: response.status, ...location !== null ? { location } : {}, bytes: new Uint8Array() }
      }
      if (!response.ok) {
        const body = await readLimited(response, 64 * 1024).catch(() => new Uint8Array())
        throw this.downloadHttpError(provider, response.status, body)
      }
      return { status: response.status, bytes: await readLimited(response, this.maxImageBytes) }
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('The operation was cancelled.', 'AbortError')
      if (timedOut) throw new StudioError('UPSTREAM_TIMEOUT', `Image download exceeded ${timeoutMs} ms.`, 408, { cause: error })
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
