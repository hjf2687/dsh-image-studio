import type { ApiResponse } from '../shared/types.ts'
import { galleryPath, normalizeGalleryPage, normalizeGalleryQuery } from './gallery-query.ts'
import type { GalleryPageData, GalleryQueryInput, StudioStateSnapshot } from './gallery-query.ts'
import {
  PROMPT_PRESETS_PATH,
  normalizePromptLibraryPage,
  normalizePromptPresets,
  promptLibraryPath,
  promptPresetDeleteBody,
  promptPresetPayload,
} from './prompt-library.ts'
import type {
  PromptLibraryPage,
  PromptLibraryPreset,
  PromptLibraryQueryInput,
} from './prompt-library.ts'

const API_ROOT = '/image-studio/api'

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/json')
  let response: Response
  try {
    response = await fetch(`${API_ROOT}${path}`, { ...init, headers, credentials: 'same-origin' })
  } catch (error) {
    throw new Error(`无法连接映像工坊服务：${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  let payload: ApiResponse<T>
  try {
    payload = JSON.parse(text) as ApiResponse<T>
  } catch {
    throw new Error(`服务返回了无法识别的响应（HTTP ${response.status}）`)
  }
  if (!response.ok || !payload.ok) {
    const message = payload.ok ? `请求失败（HTTP ${response.status}）` : payload.error.message
    throw new Error(message)
  }
  return payload.data
}

export function jsonInit(method: string, body?: unknown): RequestInit {
  return { method, body: body === undefined ? undefined : JSON.stringify(body) }
}

/**
 * Shared application state without the image index. `galleryLimit=0` tells the
 * Host to answer `gallery: []` plus `galleryTotal`, so opening the studio no
 * longer downloads every gallery record (prompts, params) before first paint.
 */
export async function fetchState(): Promise<StudioStateSnapshot> {
  return api<StudioStateSnapshot>('/state?galleryLimit=0')
}

/**
 * One page of gallery images. Paging lives on the Host, so the client renders
 * only the current page instead of the whole collection. The response shape is
 * normalized because an older Host answered a bare array.
 */
export async function fetchGalleryPage(input: GalleryQueryInput = {}): Promise<GalleryPageData> {
  const query = normalizeGalleryQuery(input)
  const payload = await api<unknown>(galleryPath(query))
  return normalizeGalleryPage(payload, query)
}

/**
 * One page of the Host prompt library. The page carries its own category chips,
 * personal presets and non-fatal parse warnings, so the drawer never needs a
 * second round trip. This is a manual picker: the whole library is returned.
 */
export async function fetchPromptLibrary(input: PromptLibraryQueryInput = {}): Promise<PromptLibraryPage> {
  const payload = await api<unknown>(promptLibraryPath(input))
  return normalizePromptLibraryPage(payload, input)
}

/**
 * Save (or overwrite) one personal preset. The Host answers `{ presets }` with
 * its whole authoritative list, so the drawer updates that list in place and
 * never has to reload the library.
 */
export async function savePromptPreset(name: string, text: string): Promise<PromptLibraryPreset[]> {
  const payload = await api<unknown>(PROMPT_PRESETS_PATH, jsonInit('POST', promptPresetPayload(name, text)))
  return normalizePromptPresets(payload)
}

/** Delete one personal preset by name; the Host answers the remaining `{ presets }`. */
export async function deletePromptPreset(name: string): Promise<PromptLibraryPreset[]> {
  const payload = await api<unknown>(PROMPT_PRESETS_PATH, jsonInit('DELETE', promptPresetDeleteBody(name)))
  return normalizePromptPresets(payload)
}
