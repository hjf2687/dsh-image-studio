import type { ClientReference } from './App.tsx'
import type { ReferenceInput } from '../shared/types.ts'

/**
 * Upload plumbing for the create page, isolated from React so the FileReader
 * races can be tested. Two regressions are covered here:
 *
 * 1. An upload read that finishes after the user removed references (or after a
 *    model switch) must not append its file to the new draft.
 * 2. A preview made with `URL.createObjectURL` must be revoked on removal,
 *    otherwise every upload leaks a blob for the lifetime of the page.
 */

export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const MAX_REFERENCE_BYTES = 12 * 1024 * 1024
export const MAX_REFERENCE_MEGABYTES = 12

export interface UploadFileLike {
  name: string
  type: string
  size: number
}

export function validateImageFile(file: UploadFileLike): string {
  const type = typeof file.type === 'string' ? file.type.trim().toLowerCase() : ''
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(type)) return `“${file.name}”不是支持的图片格式`
  if (!Number.isFinite(file.size) || file.size <= 0) return `“${file.name}”是空文件`
  if (file.size > MAX_REFERENCE_BYTES) return `“${file.name}”超过 ${MAX_REFERENCE_MEGABYTES} MiB，请先压缩`
  return ''
}

/** `data:image/png;base64,AAAA` -> `AAAA`, without throwing on malformed input. */
export function dataUrlPayload(value: unknown): string {
  if (typeof value !== 'string') return ''
  const marker = value.indexOf(',')
  if (marker < 0 || !/^data:/i.test(value)) return ''
  return value.slice(marker + 1)
}

export function isSupportedMediaType(value: string): value is typeof ACCEPTED_IMAGE_TYPES[number] {
  return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(value)
}

/** Object URLs handed out by `createPreviewUrl`, so a removal can revoke exactly once. */
const liveObjectUrls = new Set<string>()

export function isObjectUrl(url: string | undefined): boolean {
  return typeof url === 'string' && /^blob:/i.test(url)
}

export type PreviewUrlFactory = (file: Blob) => string | undefined

export function createPreviewUrl(file: Blob, factory?: PreviewUrlFactory): string | undefined {
  try {
    const url = (factory ?? ((blob: Blob) => URL.createObjectURL(blob)))(file)
    // Only object URLs have a lifetime owned by this page. Tracking a factory's
    // non-blob sentinel would let the same Host URL enter the registry twice and
    // make one removal revoke a URL still used by another reference.
    if (typeof url === 'string' && isObjectUrl(url) && !liveObjectUrls.has(url)) liveObjectUrls.add(url)
    return url
  } catch {
    return undefined
  }
}

export function releasePreviewUrl(url: string | undefined): void {
  if (typeof url !== 'string' || !liveObjectUrls.has(url)) return
  liveObjectUrls.delete(url)
  // Only blob: URLs belong to this page; a Host /media/... URL must never be revoked.
  if (!isObjectUrl(url)) return
  try { URL.revokeObjectURL(url) } catch { /* Node/jsdom without blob URLs. */ }
}

export function releaseReference(reference: ClientReference | undefined): void {
  if (!reference) return
  releasePreviewUrl(reference.url)
}

export function releaseReferences(references: readonly ClientReference[]): void {
  for (const reference of references) releaseReference(reference)
}

/**
 * Free the preview URLs of references that disappeared from the draft. Only the
 * removed ones are revoked: references that survived the update keep their blob
 * URL, otherwise every reuse/trim would blank an image the user can still see.
 */
export function releaseDroppedReferences(previous: readonly ClientReference[], next: readonly ClientReference[]): void {
  const keep = new Set(next.map(reference => reference.url).filter(Boolean))
  for (const reference of previous) {
    if (reference.url && keep.has(reference.url)) continue
    releaseReference(reference)
  }
}

export function livePreviewUrlCount(): number {
  return liveObjectUrls.size
}

export function resetPreviewUrls(): void {
  for (const url of [...liveObjectUrls]) releasePreviewUrl(url)
}

export type ReadResult = {
  ok: true
  reference: ClientReference
} | {
  ok: false
  error: string
}

export interface ReaderDependencies {
  /** Injectable for tests; defaults to the real FileReader. */
  readAsDataUrl?: (file: Blob) => Promise<string>
  createPreview?: (file: Blob) => string | undefined
}

function readWithFileReader(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (typeof FileReader === 'undefined') { reject(new Error('FileReader is unavailable')); return }
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      if (!result) { reject(new Error('empty result')); return }
      resolve(result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.onabort = () => reject(new Error('read aborted'))
    reader.readAsDataURL(file)
  })
}

/**
 * Read one picked file into a gallery-ready reference. The caller is
 * responsible for the draft token (see `UploadBatch`), because only it knows
 * whether the read result still belongs to the current draft.
 */
export async function readReferenceFile(file: UploadFileLike & Blob, dependencies: ReaderDependencies = {}): Promise<ReadResult> {
  const invalid = validateImageFile(file)
  if (invalid) return { ok: false, error: invalid }
  let raw: string
  try {
    raw = await (dependencies.readAsDataUrl ?? readWithFileReader)(file)
  } catch {
    return { ok: false, error: `无法读取“${file.name}”` }
  }
  const data = dataUrlPayload(raw)
  if (!data) return { ok: false, error: `无法读取“${file.name}”` }
  const mediaType = isSupportedMediaType(file.type) ? file.type : 'image/png'
  const input: ReferenceInput = { type: 'upload', name: file.name, mediaType, data }
  return { ok: true, reference: { input, name: file.name, url: createPreviewUrl(file, dependencies.createPreview) } }
}

export interface UploadBatchOptions {
  /** Returns false when the draft changed (references cleared, model switched). */
  isCurrent: () => boolean
  /** Read the live reference count. */
  count: () => number
  capacity: () => number
  onReference: (reference: ClientReference) => boolean
  onError?: (message: string) => void
}

/**
 * Sequential upload runner. Every result is re-checked against the live draft
 * before it is applied, so a read that completes late cannot push the draft over
 * the model's capacity or land in a draft that was reset meanwhile.
 */
export async function uploadReferences(files: readonly (UploadFileLike & Blob)[], options: UploadBatchOptions, dependencies: ReaderDependencies = {}): Promise<number> {
  let added = 0
  for (const file of files) {
    if (!options.isCurrent()) return added
    const room = options.capacity() - options.count()
    if (room <= 0) {
      options.onError?.(`参考图最多 ${options.capacity()} 张`)
      return added
    }
    const result = await readReferenceFile(file, dependencies)
    if (!options.isCurrent()) {
      if (result.ok) releaseReference(result.reference)
      return added
    }
    if (!result.ok) { options.onError?.(result.error); continue }
    if (!options.onReference(result.reference)) { releaseReference(result.reference); continue }
    added += 1
  }
  return added
}

/**
 * Draft epoch: bumped on every model switch or reference reset, so a FileReader
 * started under an older draft reports "not current" when it finally resolves.
 */
export interface DraftEpoch {
  current(): number
  bump(): number
  is(token: number): boolean
}

export function createDraftEpoch(): DraftEpoch {
  let epoch = 0
  return {
    current() { return epoch },
    bump() { epoch += 1; return epoch },
    is(token: number) { return token === epoch },
  }
}

/**
 * In-flight upload counter.
 *
 * The React state update from `setUploading` only becomes visible on the next
 * render, so a keyboard-triggered generate (Ctrl+Enter) or a second file pick in
 * the same tick could still read the old value and slip past the "an upload is
 * running" guard. This tracker updates its own count synchronously and only
 * mirrors it into state for rendering.
 */
export interface UploadTracker {
  readonly active: number
  busy(): boolean
  begin(): number
  end(): number
}

export function createUploadTracker(onChange: (active: number) => void = () => {}): UploadTracker {
  let active = 0
  return {
    get active() { return active },
    busy() { return active > 0 },
    begin() {
      active += 1
      try { onChange(active) } catch { /* A detached render callback must not break the upload. */ }
      return active
    },
    end() {
      // Floor at zero: a failed or aborted batch must never leave the gate stuck
      // closed, which would block generation for the rest of the session.
      active = Math.max(0, active - 1)
      try { onChange(active) } catch { /* See above. */ }
      return active
    },
  }
}
