import type { GalleryImage } from '../shared/types.ts'

/** Presentation-only metadata: gallery grids use the thumbnail, details use url. */
export type GalleryMediaKind = 'image' | 'video'

export interface GalleryMediaDisplay {
  src: string
  width?: number
  height?: number
  /** True when a Host thumbnail is available; false for the original fallback. */
  thumbnail: boolean
}

function positiveDimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined
}

function safeMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed === '#') return undefined
  try {
    const parsed = new URL(trimmed, 'https://image-studio.invalid')
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'blob:') return undefined
    return trimmed
  } catch { return undefined }
}

export function galleryMediaKind(image: GalleryImage): GalleryMediaKind {
  return image.mediaType?.startsWith('video/') ? 'video' : 'image'
}

/**
 * Gallery cards/pickers request the small Host thumbnail and reserve its aspect
 * ratio. Older Hosts without thumbnail fields transparently fall back to the
 * original URL/dimensions; the detail view must call this with `original: true`.
 */
export function galleryMediaDisplay(image: GalleryImage, options: { original?: boolean } = {}): GalleryMediaDisplay {
  const original = safeMediaUrl(image.url)
  const thumbnail = options.original ? undefined : safeMediaUrl(image.thumbnailUrl)
  return {
    src: thumbnail ?? original ?? '',
    width: positiveDimension(options.original ? image.width : (positiveDimension(image.thumbnailWidth) ?? image.width)),
    height: positiveDimension(options.original ? image.height : (positiveDimension(image.thumbnailHeight) ?? image.height)),
    thumbnail: thumbnail !== undefined,
  }
}

/** Gallery cards always use a square crop; image width/height still reserve intrinsic space. */
export function galleryMediaStyle(_display: GalleryMediaDisplay): { aspectRatio: string } {
  return { aspectRatio: '1 / 1' }
}

export type StudioErrorKind = 'upload' | 'validation' | 'generation' | 'network'

export interface StudioError {
  kind: StudioErrorKind
  message: string
}

export const STUDIO_ERROR_TITLES: Record<StudioErrorKind, string> = {
  upload: '参考图片未能添加',
  validation: '请检查填写内容',
  generation: '这次没有生成成功',
  network: '无法连接映像工坊',
}

export function studioError(kind: StudioErrorKind, message: string): StudioError {
  return { kind, message }
}

/** Fetch rejects and transport failures are network errors; API responses are generation errors. */
export function asStudioError(reason: unknown, fallbackKind: StudioErrorKind = 'generation'): StudioError {
  const message = reason instanceof Error ? reason.message : String(reason)
  const kind: StudioErrorKind = reason instanceof TypeError
    || /failed to fetch|networkerror|load failed|无法连接|网络连接|网络请求失败|ECONN(?:REFUSED|RESET)|ETIMEDOUT/i.test(message)
    ? 'network'
    : fallbackKind
  return studioError(kind, message)
}

export interface StudioErrorState {
  error?: string | StudioError
}

/** Accept the legacy plain string while new callers persist a classified error. */
export function studioErrorOf(error: StudioErrorState['error']): StudioError | null {
  if (!error) return null
  return typeof error === 'string' ? studioError('generation', error) : error
}
