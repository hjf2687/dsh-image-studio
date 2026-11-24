import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  GALLERY_ALL,
  GALLERY_MAX_PAGE_SIZE,
  GALLERY_PAGE_SIZE,
  clampOffsetAfterPage,
  createSequenceGuard,
  galleryModelIdOf,
  galleryPath,
  gallerySearchParams,
  gallerySourceFilterOf,
  gallerySourceOf,
  galleryTotalOf,
  hasNextPage,
  mergeGalleryImages,
  normalizeGalleryPage,
  normalizeGalleryQuery,
  pageCount,
} from '../src/client/gallery-query.ts'

const image = (id, overrides = {}) => ({
  id,
  fileName: `${id}.png`,
  mediaType: 'image/png',
  bytes: 10,
  prompt: `prompt ${id}`,
  params: {},
  source: 'studio',
  createdAt: 1,
  url: `/image-studio/media/${id}.png`,
  ...overrides,
})

test('state without images still reports the gallery counter', () => {
  // GET /state?galleryLimit=0 answers gallery:[] + galleryTotal; the tab badge
  // and the empty-state check must use the total, not the (always empty) array.
  assert.equal(galleryTotalOf({ gallery: [], galleryTotal: 42 }), 42)
  assert.equal(galleryTotalOf({ gallery: [], galleryTotal: 0 }), 0)
  assert.equal(galleryTotalOf({ gallery: [] }), 0)
  // Older payloads without galleryTotal keep working.
  assert.equal(galleryTotalOf({ gallery: [image('a'), image('b')] }), 2)
  assert.equal(galleryTotalOf(null), 0)
  assert.equal(galleryTotalOf({ gallery: [], galleryTotal: -3 }), 0)
})

test('query normalization maps the client filters onto the Host paging contract', () => {
  const query = normalizeGalleryQuery({ query: '  海边  ', source: 'chat', modelId: 'model-1', offset: 120, limit: 500 })
  assert.equal(query.query, '海边')
  assert.equal(query.source, 'chat')
  assert.equal(query.modelId, 'model-1')
  assert.equal(query.offset, 120)
  // A limit above the Host cap must not be sent; the response would be truncated silently.
  assert.equal(query.limit, Math.min(GALLERY_MAX_PAGE_SIZE, 500))
  assert.equal(query.limit, GALLERY_MAX_PAGE_SIZE)
})

test('query normalization drops sentinels and clamps bad paging values', () => {
  const all = normalizeGalleryQuery({ source: 'all', modelId: 'all', offset: -10, limit: 0 })
  assert.equal(all.source, undefined)
  assert.equal(all.modelId, undefined)
  assert.equal(all.offset, 0)
  assert.equal(all.limit, 1)
  const unknownSource = normalizeGalleryQuery({ source: 'elsewhere' })
  assert.equal(unknownSource.source, undefined)
  // Non-numeric offsets must not become NaN in the query string.
  const fallback = normalizeGalleryQuery({ offset: 'abc', limit: Number.NaN })
  assert.equal(fallback.offset, 0)
  assert.equal(fallback.limit, GALLERY_PAGE_SIZE)
})

test('gallery path serializes only meaningful filters', () => {
  const params = gallerySearchParams({ query: 'cat', modelId: 'm1' })
  assert.equal(params.get('query'), 'cat')
  assert.equal(params.get('modelId'), 'm1')
  assert.equal(params.get('source'), null)
  assert.equal(params.get('offset'), '0')
  assert.equal(params.get('limit'), String(GALLERY_PAGE_SIZE))
  assert.match(galleryPath({ offset: 60 }), /^\/gallery\?offset=60&limit=\d+$/)
  assert.match(galleryPath({ query: 'a b' }), /query=a\+b/)
})

test('select values are narrowed to real filters instead of sentinels', () => {
  // The Host filters by the real model id; the UI sentinel "all" must never be sent.
  assert.equal(gallerySourceOf('chat'), 'chat')
  assert.equal(gallerySourceOf('import'), 'import')
  assert.equal(gallerySourceOf('all'), undefined)
  assert.equal(gallerySourceOf(''), undefined)
  assert.equal(gallerySourceOf(undefined), undefined)
  assert.equal(gallerySourceFilterOf('studio'), 'studio')
  // An unknown value falls back to "all" so the <select> stays controlled.
  assert.equal(gallerySourceFilterOf('elsewhere'), GALLERY_ALL)
  assert.equal(galleryModelIdOf('model-9'), 'model-9')
  assert.equal(galleryModelIdOf(GALLERY_ALL), undefined)
  assert.equal(galleryModelIdOf('  '), undefined)
  // A sentinel never reaches the query string.
  assert.equal(gallerySearchParams({ source: gallerySourceOf('all'), modelId: galleryModelIdOf('all') }).toString(), `offset=0&limit=${GALLERY_PAGE_SIZE}`)
})

test('paged response keeps total/offset/limit and tolerates an array response', () => {
  const page = normalizeGalleryPage({ images: [image('a'), image('b')], total: 90, offset: 60, limit: 60 })
  assert.equal(page.images.length, 2)
  assert.equal(page.total, 90)
  assert.equal(page.offset, 60)
  assert.equal(page.limit, 60)
  // An older Host returned a bare array; it must degrade to one page, not crash.
  const legacy = normalizeGalleryPage([image('a')], { offset: 0, limit: 60 })
  assert.equal(legacy.images.length, 1)
  assert.equal(legacy.total, 1)
  // Junk entries are filtered so a malformed record cannot break the grid.
  const dirty = normalizeGalleryPage({ images: [image('a'), { id: 5 }, null], total: 3, offset: 0, limit: 60 })
  assert.equal(dirty.images.length, 1)
  const empty = normalizeGalleryPage(undefined)
  assert.deepEqual(empty.images, [])
  assert.equal(empty.total, 0)
})

test('page math covers pagination boundaries', () => {
  assert.equal(pageCount(0, 60), 1)
  assert.equal(pageCount(60, 60), 1)
  assert.equal(pageCount(61, 60), 2)
  assert.equal(pageCount(120, 60), 2)
  assert.equal(pageCount(500, 0), 9)
  assert.equal(hasNextPage({ images: new Array(60).fill(0).map((_, index) => image(`i${index}`)), total: 120, offset: 0, limit: 60 }), true)
  assert.equal(hasNextPage({ images: [image('a')], total: 61, offset: 60, limit: 60 }), false)
  assert.equal(hasNextPage(null), false)
})

test('deleting the last image of a trailing page rewinds the offset', () => {
  // 61 images, page size 60, we are on the second page with 1 item; after deleting
  // it the page is empty and offset 60 would render an empty grid forever.
  const rewound = clampOffsetAfterPage({ images: [], total: 60, offset: 60, limit: 60 })
  assert.equal(rewound, 0)
  const stillValid = clampOffsetAfterPage({ images: [image('a')], total: 121, offset: 60, limit: 60 })
  assert.equal(stillValid, null)
  const beyondEnd = clampOffsetAfterPage({ images: [], total: 1, offset: 600, limit: 60 })
  assert.equal(beyondEnd, 0)
})

test('stale reload responses are ignored by sequence token', async () => {
  const guard = createSequenceGuard()
  const first = guard.issue()
  const second = guard.issue()
  assert.ok(second > first)
  assert.equal(guard.latest(), second)
  // The slow first response lands last; it must not overwrite the newer state.
  assert.equal(guard.isLatest(first), false)
  assert.equal(guard.isLatest(second), true)
  // A third refresh started later still wins over the second one.
  const third = guard.issue()
  assert.equal(guard.isLatest(second), false)
  assert.equal(guard.isLatest(third), true)
})

test('mergeGalleryImages appends without duplicating ids', () => {
  const merged = mergeGalleryImages([image('a'), image('b')], [image('b'), image('c')])
  assert.deepEqual(merged.map(item => item.id), ['a', 'b', 'c'])
})
