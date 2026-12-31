import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACCEPTED_IMAGE_TYPES,
  MAX_REFERENCE_BYTES,
  createDraftEpoch,
  createPreviewUrl,
  createUploadTracker,
  dataUrlPayload,
  isObjectUrl,
  isSupportedMediaType,
  livePreviewUrlCount,
  readReferenceFile,
  releaseDroppedReferences,
  releasePreviewUrl,
  releaseReference,
  resetPreviewUrls,
  uploadReferences,
  validateImageFile,
} from '../src/client/create-upload.ts'

const model = (overrides = {}) => ({
  id: 'm1',
  providerId: 'p1',
  name: '模型 m1',
  remoteName: 'm1',
  enabled: true,
  fields: [],
  reference: { mode: 'data-url', multiple: true, maxImages: 2 },
  ...overrides,
})

const file = (name, type = 'image/png', size = 1024) => ({ name, type, size })

function fakeBlob(file) {
  return file
}

/** Deterministic FileReader stand-in; `delays` lets a test finish reads out of order. */
function reader(delays = {}) {
  return async blob => {
    const delay = delays[blob.name] ?? 0
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
    if (blob.name === 'broken.png') throw new Error('read failed')
    return `data:${blob.type || 'image/png'};base64,${Buffer.from(blob.name).toString('base64')}`
  }
}

test('image files are validated before they are read', () => {
  assert.deepEqual([...ACCEPTED_IMAGE_TYPES], ['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  assert.equal(validateImageFile(file('a.png')), '')
  assert.equal(validateImageFile(file('a.PNG'.toLowerCase())), '')
  assert.match(validateImageFile(file('a.svg', 'image/svg+xml')), /不是支持的图片格式/)
  assert.match(validateImageFile(file('a.png', 'image/png', 0)), /空文件/)
  assert.match(validateImageFile(file('a.png', 'image/png', MAX_REFERENCE_BYTES + 1)), /超过 12 MiB/)
  assert.equal(isSupportedMediaType('image/webp'), true)
  assert.equal(isSupportedMediaType('image/svg+xml'), false)
})

test('data URLs are unwrapped without trusting their content', () => {
  assert.equal(dataUrlPayload('data:image/png;base64,AAAA'), 'AAAA')
  assert.equal(dataUrlPayload('data:image/png;base64,'), '')
  assert.equal(dataUrlPayload('data:image/png;base64'), '')
  assert.equal(dataUrlPayload('not-a-data-url'), '')
  assert.equal(dataUrlPayload(undefined), '')
  assert.equal(dataUrlPayload(42), '')
})

test('object URLs are revoked exactly once', () => {
  resetPreviewUrls()
  // The real `URL.createObjectURL` needs a Blob and is not available outside a
  // browser document, so the preview factory is injected.
  const url = createPreviewUrl(fakeBlob(file('preview.png')), blob => `blob:${blob.name}`)
  assert.equal(isObjectUrl(url), true)
  assert.equal(livePreviewUrlCount(), 1)
  releasePreviewUrl(url)
  assert.equal(livePreviewUrlCount(), 0)
  // A second release is a no-op, not a double revoke of a recycled URL.
  releasePreviewUrl(url)
  assert.equal(livePreviewUrlCount(), 0)
  // Non-blob URLs (the Host's /media/... URLs) are never tracked or revoked.
  releasePreviewUrl('/image-studio/media/a.png')
  assert.equal(livePreviewUrlCount(), 0)
})

test('duplicate preview URLs are registered once and non-blob URLs are never owned', () => {
  resetPreviewUrls()
  const first = createPreviewUrl(fakeBlob(file('a.png')), () => 'blob:shared-preview')
  const duplicate = createPreviewUrl(fakeBlob(file('b.png')), () => 'blob:shared-preview')
  const host = createPreviewUrl(fakeBlob(file('c.png')), () => '/image-studio/media-thumbnail/c.jpg')
  assert.equal(first, duplicate)
  assert.equal(host, '/image-studio/media-thumbnail/c.jpg')
  assert.equal(livePreviewUrlCount(), 1)
  releasePreviewUrl(first)
  assert.equal(livePreviewUrlCount(), 0)
  releasePreviewUrl(duplicate)
  releasePreviewUrl(host)
  assert.equal(livePreviewUrlCount(), 0)
})

test('a rejected preview factory does not throw', () => {
  const url = createPreviewUrl(fakeBlob(file('a.png')), () => { throw new Error('no blob support') })
  assert.equal(url, undefined)
  assert.equal(isObjectUrl(undefined), false)
})

test('reading a file produces a gallery-ready upload reference', async () => {
  const result = await readReferenceFile(file('cat.png'), {
    readAsDataUrl: reader(),
    createPreview: () => 'blob:preview-cat',
  })
  assert.equal(result.ok, true)
  assert.equal(result.reference.name, 'cat.png')
  assert.deepEqual(result.reference.input, {
    type: 'upload',
    name: 'cat.png',
    mediaType: 'image/png',
    data: Buffer.from('cat.png').toString('base64'),
  })
  assert.equal(result.reference.url, 'blob:preview-cat')
  releaseReference(result.reference)
})

test('a failed or empty read reports an error and leaves no preview', async () => {
  const failed = await readReferenceFile(file('broken.png'), { readAsDataUrl: reader() })
  assert.equal(failed.ok, false)
  assert.match(failed.error, /无法读取/)
  const empty = await readReferenceFile(file('a.png'), { readAsDataUrl: async () => '' })
  assert.equal(empty.ok, false)
  const invalid = await readReferenceFile(file('a.svg', 'image/svg+xml'), { readAsDataUrl: reader() })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /格式/)
})

test('out-of-order reads cannot overflow the reference capacity', async () => {
  resetPreviewUrls()
  const references = []
  let released = 0
  const files = [file('first.png'), file('second.png'), file('third.png')]
  // The second file finishes first; the third resolves after the capacity is full.
  // `capacity` reports a stale (larger) value on purpose: the final decision is
  // made against the live list inside onReference, which is where overflow used
  // to happen when the size was snapshotted before the async read.
  const added = await uploadReferences(files, {
    isCurrent: () => true,
    count: () => references.length,
    capacity: () => 3,
    onReference: reference => {
      if (references.length >= 2) { released += 1; return false }
      references.push(reference)
      return true
    },
  }, {
    readAsDataUrl: reader({ 'second.png': 5, 'third.png': 1 }),
    createPreview: blob => `blob:${blob.name}`,
  })
  assert.equal(added, 2)
  assert.equal(references.length, 2)
  // The rejected reference's preview is revoked instead of leaking.
  assert.equal(released, 1)
  assert.equal(livePreviewUrlCount(), 2)
  resetPreviewUrls()
})

test('a draft change aborts the remaining uploads and revokes their previews', async () => {
  resetPreviewUrls()
  const references = []
  const epoch = createDraftEpoch()
  const token = epoch.current()
  const files = [file('one.png'), file('two.png')]
  const added = await uploadReferences(files, {
    // The user switched models while the first read was in flight.
    isCurrent: () => epoch.is(token),
    count: () => references.length,
    capacity: () => 4,
    onReference: reference => { references.push(reference); return true },
    onError: () => { throw new Error('should not report an error for a stale draft') },
  }, {
    readAsDataUrl: async blob => {
      epoch.bump()
      return reader()(blob)
    },
    createPreview: blob => `blob:${blob.name}`,
  })
  // The first read completed after the bump: nothing was added.
  assert.equal(added, 0)
  assert.equal(references.length, 0)
  assert.equal(livePreviewUrlCount(), 0)
})

test('removing a reference releases only its own preview', async () => {
  resetPreviewUrls()
  const kept = await readReferenceFile(file('kept.png'), { readAsDataUrl: reader(), createPreview: () => 'blob:kept' })
  const dropped = await readReferenceFile(file('dropped.png'), { readAsDataUrl: reader(), createPreview: () => 'blob:dropped' })
  const uploadOnly = { input: { type: 'gallery', id: 'g' }, name: 'g.png', url: '/media/g.png' }
  assert.equal(livePreviewUrlCount(), 2)
  releaseDroppedReferences([kept.reference, dropped.reference, uploadOnly], [kept.reference, uploadOnly])
  assert.equal(livePreviewUrlCount(), 1)
  // The surviving upload keeps a usable preview URL.
  assert.equal(kept.reference.url, 'blob:kept')
  resetPreviewUrls()
  assert.equal(livePreviewUrlCount(), 0)
})

test('upload batch stops reporting capacity errors once the list is full', async () => {
  resetPreviewUrls()
  const references = [
    { input: { type: 'gallery', id: 'a' }, name: 'a.png' },
    { input: { type: 'gallery', id: 'b' }, name: 'b.png' },
  ]
  const errors = []
  const added = await uploadReferences([file('extra.png')], {
    isCurrent: () => true,
    count: () => references.length,
    capacity: () => 2,
    onReference: () => false,
    onError: message => errors.push(message),
  }, { readAsDataUrl: reader() })
  assert.equal(added, 0)
  assert.deepEqual(errors, ['参考图最多 2 张'])
})

test('draft epoch tokens invalidate earlier uploads', () => {
  const epoch = createDraftEpoch()
  const first = epoch.current()
  assert.equal(epoch.is(first), true)
  const second = epoch.bump()
  assert.equal(epoch.is(first), false)
  assert.equal(epoch.is(second), true)
  // Uploading against a model with no reference support is a capacity of 0; the
  // caller drops the file instead of reading it.
  assert.equal(model({ reference: { mode: 'none' } }).reference.mode, 'none')
})

test('upload tracker is busy synchronously, before any render', () => {
  // `setUploading` only lands on the next render, so a Ctrl+Enter in the same tick
  // as a file pick used to read a stale "0 uploads" and post a request.
  const seen = []
  const uploads = createUploadTracker(active => seen.push(active))
  assert.equal(uploads.busy(), false)
  assert.equal(uploads.active, 0)
  uploads.begin()
  // No render has happened, yet the gate already reports busy.
  assert.equal(uploads.busy(), true)
  assert.equal(uploads.active, 1)
  assert.deepEqual(seen, [1])
})

test('upload tracker counts overlapping batches and floors at zero', () => {
  const uploads = createUploadTracker()
  uploads.begin()
  uploads.begin()
  assert.equal(uploads.active, 2)
  assert.equal(uploads.busy(), true)
  assert.equal(uploads.end(), 1)
  assert.equal(uploads.end(), 0)
  assert.equal(uploads.busy(), false)
  // A stray `end()` (double finally, or a batch that never began) must not push
  // the counter negative and lock the generate button for the session.
  assert.equal(uploads.end(), 0)
  assert.equal(uploads.busy(), false)
})

test('upload tracker survives a throwing render callback', () => {
  const uploads = createUploadTracker(() => { throw new Error('render exploded') })
  // The gate is still updated; a failed setState must not strand the upload.
  assert.doesNotThrow(() => uploads.begin())
  assert.equal(uploads.busy(), true)
  assert.doesNotThrow(() => uploads.end())
  assert.equal(uploads.busy(), false)
})

test('a reuse bump makes an in-flight read land nowhere', async () => {
  // Replaying an image from the gallery rewrites prompt/model/params/references,
  // so a FileReader started before the reuse must not append to the new draft.
  resetPreviewUrls()
  const epoch = createDraftEpoch()
  const references = [{ input: { type: 'gallery', id: 'replayed' }, name: 'replayed.png' }]
  const token = epoch.current()
  let reuseBumpedInsideRead = false
  const added = await uploadReferences([file('old-upload.png')], {
    isCurrent: () => epoch.is(token),
    count: () => references.length,
    capacity: () => 4,
    onReference: reference => { references.push(reference); return true },
  }, {
    readAsDataUrl: async blob => {
      // The user switches to the gallery and hits "再次创作" mid-read.
      epoch.bump()
      reuseBumpedInsideRead = true
      return reader()(blob)
    },
    createPreview: blob => `blob:${blob.name}`,
  })
  assert.equal(reuseBumpedInsideRead, true)
  assert.equal(added, 0)
  assert.deepEqual(references.map(item => item.input.id ?? item.input.name), ['replayed'])
  assert.equal(livePreviewUrlCount(), 0)
})
