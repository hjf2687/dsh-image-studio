import { Buffer } from 'node:buffer'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { GalleryQuery, GenerateRequest, PromptLibraryQuery } from '../shared/types.ts'
import type { ConnectionResolver, ConnectionService, HostContext } from './context.ts'
import { invariant, publicError, StudioError } from './errors.ts'
import { ImageGenerator, normalizeGenerateRequest } from './generator.ts'
import { PromptLibrary, PROMPT_LIBRARY_DEFAULT_LIMIT, PROMPT_LIBRARY_MAX_LIMIT } from './prompt-library.ts'
import { isRecord } from './validation.ts'
import type { SettingsPatch, Store } from './store.ts'

export { PROMPT_LIBRARY_DEFAULT_LIMIT, PROMPT_LIBRARY_MAX_LIMIT } from './prompt-library.ts'

export const API_PREFIX = '/image-studio'
export const MAX_HTTP_BODY_BYTES = 64 * 1024 * 1024

function json(res: ServerResponse, status: number, value: unknown): void {
  if (res.writableEnded) return
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.byteLength,
    'cache-control': 'no-store',
    ...status === 413 ? { connection: 'close' } : {},
  })
  res.end(body)
}

function success(res: ServerResponse, data: unknown, status = 200): void {
  json(res, status, { ok: true, data })
}

function method(req: IncomingMessage, expected: string): void {
  invariant(req.method === expected, 'METHOD_NOT_ALLOWED', `${req.method ?? 'Unknown'} is not allowed for this route.`, 405)
}

async function bodyJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const declared = req.headers['content-length']
  if (declared !== undefined) {
    const length = Number(declared)
    invariant(Number.isSafeInteger(length) && length >= 0, 'INVALID_BODY', 'Invalid Content-Length header.')
    if (length > MAX_HTTP_BODY_BYTES) {
      req.resume()
      throw new StudioError('BODY_TOO_LARGE', 'JSON body exceeds the 64 MiB limit.', 413)
    }
  }
  const chunks: Buffer[] = []
  let total = 0
  let tooLarge = false
  try {
    for await (const chunk of req) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += bytes.byteLength
      if (total > MAX_HTTP_BODY_BYTES) {
        tooLarge = true
      } else if (!tooLarge) {
        chunks.push(bytes)
      }
    }
  } catch (error) {
    throw new StudioError('INVALID_BODY', 'Request body could not be read completely.', 400, { cause: error })
  }
  if (tooLarge) throw new StudioError('BODY_TOO_LARGE', 'JSON body exceeds the 64 MiB limit.', 413)
  if (total === 0) return {}
  const contentType = req.headers['content-type'] ?? ''
  invariant(/^application\/json(?:\s*;|\s*$)/i.test(contentType), 'UNSUPPORTED_MEDIA_TYPE', 'JSON endpoints require Content-Type: application/json.', 415)
  let parsed: unknown
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch (error) {
    throw new StudioError('INVALID_JSON', 'Request body is not valid JSON.', 400, { cause: error })
  }
  invariant(isRecord(parsed), 'INVALID_INPUT', 'Request JSON root must be an object.')
  return parsed
}

function decodeSegment(value: string): string {
  try { return decodeURIComponent(value) } catch (error) {
    throw new StudioError('INVALID_PATH', 'Request path contains invalid percent encoding.', 400, { cause: error })
  }
}

function payload(body: Record<string, unknown>, key: 'provider' | 'model'): unknown {
  return isRecord(body[key]) ? body[key] : body
}

function booleanOption(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined) return fallback
  if (typeof value === 'boolean') return value
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0') return false
  throw new StudioError('INVALID_INPUT', `${label} must be boolean.`)
}

/** Optional non-negative integer query parameter, e.g. `offset` or `galleryLimit`. */
function queryInteger(url: URL, name: string, fallback: number | undefined, minimum: number, maximum: number): number | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return fallback
  const value = Number(raw)
  invariant(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    'INVALID_INPUT', `${name} must be an integer from ${minimum} to ${maximum}.`)
  return value
}

function queryText(url: URL, name: string, maxLength: number): string | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null) return undefined
  invariant(raw.length <= maxLength, 'INVALID_INPUT', `${name} must be at most ${maxLength} characters.`)
  return raw
}

export const GALLERY_DEFAULT_LIMIT = 60
export const GALLERY_MAX_LIMIT = 100
export const STATE_MAX_GALLERY_LIMIT = 1_000_000

/**
 * @param connection - an already-resolved Connection service, or a resolver that is
 * called per request. Pass the resolver when the Host may provide Connection after
 * this plugin is activated; a fixed value is latched for the handler's lifetime.
 */
export function createHttpHandler(store: Store, generator: ImageGenerator, connection?: ConnectionService | ConnectionResolver, library?: PromptLibrary) {
  const promptLibrary = library ?? PromptLibrary.empty('Prompt library snapshot was not loaded for this HTTP handler.')
  const resolveConnection = typeof connection === 'function' ? connection : () => connection
  // The plugin owns a bare webServer route. On DSH 0.3 the Host authenticates every
  // registered route before calling this handler (the default policy is `required`) and
  // hands the admitted Peer over as the third argument: it applies the same Host/Origin
  // fence and browser-session credential check as DSH's own /api. A request that reaches
  // us with a Peer therefore already passed, so the manual fence below only runs for
  // older Hosts that registered a bare anonymous route and exposed Connection's
  // `requestRejection`. Without either signal there is no way to tell an authenticated
  // browser session apart, so the HTTP API fails closed; the in-process tools stay usable.
  return async function handleImageStudio(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<void> {
    try {
      if (peer === undefined) {
        // Resolved per request: DSH activates plugins concurrently, so Connection may still
        // be absent while this plugin finishes activating on a cold start.
        const gate = resolveConnection()
        if (gate === undefined || typeof gate.requestRejection !== 'function') {
          json(res, 503, {
            ok: false,
            error: {
              code: 'HTTP_AUTH_UNAVAILABLE',
              message: 'Image Studio HTTP API is disabled because this Host does not provide the Connection authentication service. The image generation tools remain available.',
            },
          })
          return
        }
        const rejection = gate.requestRejection({ headers: req.headers })
        if (rejection !== undefined) {
          json(res, rejection, { ok: false, error: { code: rejection === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN', message: rejection === 401 ? 'Authentication is required.' : 'This request is not allowed from its origin.' } })
          return
        }
      }
      const url = new URL(req.url ?? '/', 'http://image-studio.local')
      const pathname = url.pathname
      invariant(pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`), 'NOT_FOUND', 'Route not found.', 404)
      const route = pathname.slice(API_PREFIX.length) || '/'

      if (route === '/api/state') {
        method(req, 'GET')
        // No parameter keeps the original full-gallery response. `galleryLimit=0` lets a
        // client read settings plus `galleryTotal` without transferring every image record.
        const galleryLimit = queryInteger(url, 'galleryLimit', undefined, 0, STATE_MAX_GALLERY_LIMIT)
        success(res, store.getState(galleryLimit !== undefined ? { galleryLimit } : {}))
        return
      }
      if (route === '/api/prompt-library') {
        method(req, 'GET')
        // Manual creation-page drawer: return the user's local library as-is,
        // including the NSFW category and adult personal presets.
        const filter: PromptLibraryQuery = {
          offset: queryInteger(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)!,
          limit: queryInteger(url, 'limit', PROMPT_LIBRARY_DEFAULT_LIMIT, 1, PROMPT_LIBRARY_MAX_LIMIT)!,
        }
        const query = queryText(url, 'query', 1000)
        if (query !== undefined && query !== '') filter.query = query
        const category = queryText(url, 'category', 200)
        if (category !== undefined && category !== '') filter.category = category
        success(res, promptLibrary.query(filter))
        return
      }
      if (route === '/api/prompt-library/presets') {
        // Personal preset editing for the manual drawer. Every response returns the
        // complete preset list so the Client never has to reload the whole library.
        if (req.method === 'POST') {
          const body = await bodyJson(req)
          await promptLibrary.savePreset(body.name, body.text)
          success(res, { presets: [...promptLibrary.presets] }, 201)
          return
        }
        if (req.method === 'DELETE') {
          const body = await bodyJson(req)
          const removed = await promptLibrary.deletePreset(body.name)
          invariant(removed, 'PRESET_NOT_FOUND', 'Preset not found.', 404)
          success(res, { presets: [...promptLibrary.presets] })
          return
        }
        method(req, 'POST')
      }
      if (route === '/api/settings') {
        method(req, 'PUT')
        const body = await bodyJson(req)
        const settings = isRecord(body.settings) ? body.settings : body
        const patch: SettingsPatch = { moveImages: body.moveImages === undefined ? settings.moveImages as boolean | undefined : body.moveImages as boolean | undefined }
        if (settings.defaultModelId !== undefined) patch.defaultModelId = settings.defaultModelId as string | null
        if (settings.imageDirectory !== undefined) patch.imageDirectory = settings.imageDirectory as string
        if (settings.autonomy !== undefined) patch.autonomy = settings.autonomy as SettingsPatch['autonomy']
        success(res, await store.updateSettings(patch))
        return
      }
      if (route === '/api/providers') {
        method(req, 'POST')
        success(res, await store.addProvider(payload(await bodyJson(req), 'provider')), 201)
        return
      }
      const providerMatch = /^\/api\/providers\/([^/]+)$/.exec(route)
      if (providerMatch) {
        const id = decodeSegment(providerMatch[1]!)
        if (req.method === 'PUT') success(res, await store.updateProvider(id, payload(await bodyJson(req), 'provider')))
        else if (req.method === 'DELETE') {
          // The Web provider editor always sends `{ cascade: true }`: it asks the user to
          // delete the provider together with its models. An omitted body keeps the
          // previous refuse-with-409 behavior for callers that do not declare cascade.
          const body = await bodyJson(req)
          const cascadeQuery = url.searchParams.get('cascade')
          const cascade = booleanOption(body.cascade ?? cascadeQuery ?? undefined, false, 'cascade')
          success(res, await store.deleteProvider(id, { cascade }))
        } else method(req, 'PUT')
        return
      }
      if (route === '/api/models') {
        method(req, 'POST')
        success(res, await store.addModel(payload(await bodyJson(req), 'model')), 201)
        return
      }
      const modelMatch = /^\/api\/models\/([^/]+)$/.exec(route)
      if (modelMatch) {
        const id = decodeSegment(modelMatch[1]!)
        if (req.method === 'PUT') success(res, await store.updateModel(id, payload(await bodyJson(req), 'model')))
        else if (req.method === 'DELETE') { await store.deleteModel(id); success(res, null) }
        else method(req, 'PUT')
        return
      }
      if (route === '/api/generate') {
        method(req, 'POST')
        const body = await bodyJson(req)
        const request = normalizeGenerateRequest(body, 'studio')
        success(res, await generator.generate(request as GenerateRequest))
        return
      }
      if (route === '/api/gallery/scan') {
        method(req, 'POST')
        await bodyJson(req)
        success(res, await store.scan())
        return
      }
      if (route === '/api/gallery') {
        method(req, 'GET')
        const query = queryText(url, 'query', 1000)
        const source = queryText(url, 'source', 32)
        const modelId = queryText(url, 'modelId', 128)
        if (source !== undefined && source !== '') {
          invariant(['chat', 'studio', 'import'].includes(source), 'INVALID_INPUT', 'source must be chat, studio, or import.')
        }
        const filter: GalleryQuery = {
          ...query !== undefined ? { query } : {},
          ...source !== undefined && source !== '' ? { source: source as GalleryQuery['source'] } : {},
          ...modelId !== undefined && modelId !== '' ? { modelId } : {},
          offset: queryInteger(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)!,
          limit: queryInteger(url, 'limit', GALLERY_DEFAULT_LIMIT, 1, GALLERY_MAX_LIMIT)!,
        }
        success(res, store.queryGallery(filter))
        return
      }
      const galleryMatch = /^\/api\/gallery\/([^/]+)$/.exec(route)
      if (galleryMatch) {
        const id = decodeSegment(galleryMatch[1]!)
        if (req.method === 'GET') {
          success(res, store.getGalleryImage(id))
        } else if (req.method === 'DELETE') {
          const body = await bodyJson(req)
          const queryValue = url.searchParams.has('deleteFile') ? url.searchParams.get('deleteFile') : url.searchParams.get('file')
          const deleteFile = booleanOption(body.deleteFile ?? body.file ?? queryValue, true, 'deleteFile')
          success(res, await store.deleteImage(id, deleteFile))
        } else method(req, 'GET')
        return
      }
      if (route.startsWith('/media-thumbnail/')) {
        method(req, 'GET')
        const rawName = route.slice('/media-thumbnail/'.length)
        invariant(rawName && !rawName.includes('/'), 'INVALID_FILE_NAME', 'Only one indexed filename is allowed.', 403)
        const thumbnail = await store.readThumbnail(decodeSegment(rawName))
        if (thumbnail === undefined) {
          const { record, data } = await store.readMedia(decodeSegment(rawName))
          res.writeHead(200, {
            'content-type': record.mediaType, 'content-length': data.byteLength,
            'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff',
          })
          res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
          return
        }
        res.writeHead(200, {
          'content-type': 'image/jpeg', 'content-length': thumbnail.data.byteLength,
          'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
        })
        res.end(Buffer.from(thumbnail.data.buffer, thumbnail.data.byteOffset, thumbnail.data.byteLength))
        return
      }
      if (route.startsWith('/media/')) {
        method(req, 'GET')
        const rawName = route.slice('/media/'.length)
        invariant(rawName && !rawName.includes('/'), 'INVALID_FILE_NAME', 'Only one indexed filename is allowed.', 403)
        const { record, data } = await store.readMedia(decodeSegment(rawName))
        res.writeHead(200, {
          'content-type': record.mediaType,
          'content-length': data.byteLength,
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        })
        res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
        return
      }
      throw new StudioError('NOT_FOUND', 'Route not found.', 404)
    } catch (error) {
      const safe = publicError(error)
      json(res, safe.status, { ok: false, error: { code: safe.code, message: safe.message } })
    }
  }
}

/** Authenticate every route through DSH Connection's Host/Origin and browser-session checks. */
export function registerHttpRoutes(ctx: HostContext, store: Store, generator: ImageGenerator, connection?: ConnectionService | ConnectionResolver, library?: PromptLibrary): () => void {
  const handler = createHttpHandler(store, generator, connection, library)
  return ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler })
}
