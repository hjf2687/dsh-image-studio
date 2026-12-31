import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  STUDIO_ERROR_TITLES,
  asStudioError,
  galleryMediaDisplay,
  galleryMediaKind,
  galleryMediaStyle,
  studioError,
  studioErrorOf,
} from '../src/client/media.ts'

const image = (overrides = {}) => ({
  id: 'image-1', fileName: 'image-1.png', mediaType: 'image/png', bytes: 1024,
  width: 1024, height: 768, prompt: 'cat', params: {}, source: 'studio', createdAt: 1,
  url: '/image-studio/media/image-1.png', ...overrides,
})

test('gallery media prefers a Host thumbnail and reserves its dimensions', () => {
  const display = galleryMediaDisplay(image({
    thumbnailUrl: '/image-studio/media-thumbnail/image-1.jpg', thumbnailWidth: 480, thumbnailHeight: 360,
  }))
  assert.deepEqual(display, { src: '/image-studio/media-thumbnail/image-1.jpg', width: 480, height: 360, thumbnail: true })
  assert.deepEqual(galleryMediaStyle(display), { aspectRatio: '1 / 1' })
})

test('gallery media falls back to original URL and dimensions for older Hosts', () => {
  assert.deepEqual(galleryMediaDisplay(image()), {
    src: '/image-studio/media/image-1.png', width: 1024, height: 768, thumbnail: false,
  })
  assert.deepEqual(galleryMediaDisplay(image({ width: 1024, height: 768, thumbnailUrl: '   ', thumbnailWidth: 0, thumbnailHeight: -1 })), {
    src: '/image-studio/media/image-1.png', width: 1024, height: 768, thumbnail: false,
  })
  assert.deepEqual(galleryMediaStyle({ src: '/media/a.png', thumbnail: false }), { aspectRatio: '1 / 1' })
})

test('detail media always uses the original URL and full dimensions', () => {
  const original = galleryMediaDisplay(image({
    thumbnailUrl: '/media-thumbnail/a.jpg', thumbnailWidth: 480, thumbnailHeight: 360,
  }), { original: true })
  assert.equal(original.src, '/image-studio/media/image-1.png')
  assert.equal(original.width, 1024)
  assert.equal(original.height, 768)
  assert.equal(original.thumbnail, false)
})

test('media rejects unsafe URLs and recognizes video cards', () => {
  assert.equal(galleryMediaDisplay(image({ url: 'javascript:alert(1)', thumbnailUrl: 'javascript:alert(2)' })).src, '')
  assert.equal(galleryMediaDisplay(image({ url: '/media/a.png', thumbnailUrl: 'data:text/html,bad' })).src, '/media/a.png')
  assert.equal(galleryMediaKind(image()), 'image')
  assert.equal(galleryMediaKind(image({ mediaType: 'video/mp4' })), 'video')
})

test('network errors are separated from provider generation errors', () => {
  assert.equal(asStudioError(new TypeError('Failed to fetch')).kind, 'network')
  assert.equal(asStudioError(new Error('无法连接映像工坊服务：offline')).kind, 'network')
  assert.equal(asStudioError(new Error('供应商拒绝了该尺寸')).kind, 'generation')
  assert.equal(asStudioError('配额不足', 'upload').kind, 'upload')
  assert.equal(studioErrorOf(undefined), null)
  assert.equal(studioErrorOf('legacy failure').kind, 'generation')
  assert.deepEqual(studioErrorOf(studioError('validation', 'bad value')), { kind: 'validation', message: 'bad value' })
  assert.deepEqual(Object.keys(STUDIO_ERROR_TITLES), ['upload', 'validation', 'generation', 'network'])
})
