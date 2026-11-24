import type { GalleryImage, GalleryPage, GalleryQuery, PublicStudioState } from '../shared/types.ts'

/**
 * Server-side paging contract shared with the Host gallery route:
 * `GET /gallery?query=&source=&modelId=&offset=&limit=` answers
 * `{ images, total, offset, limit }`, and `GET /state?galleryLimit=0` answers
 * `{ gallery: [], galleryTotal }` so the client never downloads the whole index.
 *
 * These helpers are pure (no DOM, no fetch) so the regression tests can exercise
 * them directly with node:test.
 */

export const GALLERY_PAGE_SIZE = 60
export const GALLERY_ALL = 'all'
export const GALLERY_MAX_PAGE_SIZE = 100
export const GALLERY_SOURCES: ReadonlyArray<GalleryImage['source']> = ['chat', 'studio', 'import']

export type GalleryQueryInput = GalleryQuery
export type GalleryPageData = GalleryPage
export type StudioStateSnapshot = PublicStudioState

export interface NormalizedGalleryQuery {
  query: string
  source?: GalleryImage['source']
  modelId?: string
  offset: number
  limit: number
}

export interface SequenceGuard {
  issue(): number
  latest(): number
  isLatest(token: number): boolean
}

/**
 * Monotonic request tokens. A response may only be applied while its token is
 * still the newest one, so a slow reload cannot overwrite newer state and a
 * stale page cannot replace a newer filter result. No AbortController: the
 * in-flight Host work is intentionally left alone.
 */
export function createSequenceGuard(): SequenceGuard {
  let issued = 0
  return {
    issue() { issued += 1; return issued },
    latest() { return issued },
    isLatest(token: number) { return token === issued },
  }
}

function integer(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return fallback
}

function modelIdOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed && trimmed !== GALLERY_ALL ? trimmed : undefined
}

/** Narrow a `<select>` value to a gallery source, or `undefined` for "all". */
export function gallerySourceOf(value: string | undefined): GalleryImage['source'] | undefined {
  return GALLERY_SOURCES.includes(value as GalleryImage['source']) ? value as GalleryImage['source'] : undefined
}

/** Normalize an arbitrary `<select>` value into the source filter union. */
export function gallerySourceFilterOf(value: string): GalleryImage['source'] | typeof GALLERY_ALL {
  return gallerySourceOf(value) ?? GALLERY_ALL
}

/** `all` is a UI sentinel; the Host must receive no modelId at all. */
export function galleryModelIdOf(value: string | undefined): string | undefined {
  return modelIdOf(value)
}

export function normalizeGalleryQuery(input: GalleryQueryInput = {}): NormalizedGalleryQuery {
  const query = typeof input.query === 'string' ? input.query.trim().slice(0, 200) : ''
  const source = GALLERY_SOURCES.includes(input.source as GalleryImage['source'])
    ? input.source as GalleryImage['source']
    : undefined
  return {
    query,
    source,
    modelId: modelIdOf(input.modelId),
    offset: Math.max(0, integer(input.offset, 0)),
    limit: Math.min(GALLERY_MAX_PAGE_SIZE, Math.max(1, integer(input.limit, GALLERY_PAGE_SIZE))),
  }
}

export function gallerySearchParams(input: GalleryQueryInput = {}): URLSearchParams {
  const query = normalizeGalleryQuery(input)
  const params = new URLSearchParams()
  if (query.query) params.set('query', query.query)
  if (query.source) params.set('source', query.source)
  if (query.modelId) params.set('modelId', query.modelId)
  params.set('offset', String(query.offset))
  params.set('limit', String(query.limit))
  return params
}

export function galleryPath(input: GalleryQueryInput = {}): string {
  return `/gallery?${gallerySearchParams(input).toString()}`
}

function isGalleryImageLike(value: unknown): value is GalleryImage {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && typeof record.url === 'string'
}

/**
 * Defensive read of the paged response. An older Host answered a bare array, so
 * that shape still degrades to one page instead of blanking the gallery.
 */
export function normalizeGalleryPage(payload: unknown, requested: { offset?: number; limit?: number } = {}): GalleryPage {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
  const rawImages = Array.isArray(payload) ? payload : Array.isArray(record.images) ? record.images : []
  const images = rawImages.filter(isGalleryImageLike)
  const offset = Math.max(0, integer(record.offset, requested.offset ?? 0))
  const limit = Math.max(1, integer(record.limit, requested.limit ?? GALLERY_PAGE_SIZE))
  const total = Math.max(offset + images.length, integer(record.total, offset + images.length))
  return { images, total, offset, limit }
}

/** The sidebar counter must stay correct while `state.gallery` is empty. */
export function galleryTotalOf(state: (Pick<PublicStudioState, 'gallery'> & { galleryTotal?: number }) | null | undefined): number {
  if (!state) return 0
  const total = state.galleryTotal
  if (typeof total === 'number' && Number.isFinite(total)) return Math.max(0, Math.trunc(total))
  return Array.isArray(state.gallery) ? state.gallery.length : 0
}

export function pageCount(total: number, limit: number): number {
  const parsed = integer(limit, GALLERY_PAGE_SIZE)
  const size = parsed > 0 ? parsed : GALLERY_PAGE_SIZE
  const count = Math.max(0, integer(total, 0))
  return Math.max(1, Math.ceil(count / size))
}

/**
 * Deleting the last image of a page leaves `offset` past the end. Returns the
 * corrected offset, or null when the current offset is still valid.
 */
export function clampOffsetAfterPage(page: GalleryPage, limit = page.limit): number | null {
  const size = Math.max(1, integer(limit, GALLERY_PAGE_SIZE))
  const lastOffset = (pageCount(page.total, size) - 1) * size
  const next = Math.max(0, Math.min(page.offset, lastOffset))
  return next === page.offset ? null : next
}

export function hasNextPage(page: GalleryPage | null): boolean {
  return page !== null && page.offset + page.images.length < page.total
}

export function mergeGalleryImages(previous: readonly GalleryImage[], next: readonly GalleryImage[]): GalleryImage[] {
  const seen = new Set(previous.map(image => image.id))
  const merged = [...previous]
  for (const image of next) {
    if (seen.has(image.id)) continue
    seen.add(image.id)
    merged.push(image)
  }
  return merged
}
