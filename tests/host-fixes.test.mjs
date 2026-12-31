import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { mkdtemp, readFile, rename, mkdir, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  Store, ImageGenerator, requestImageHop, resolveValidatedAddresses,
} from '../src/host/index.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')

async function temporaryStore(t) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-host-fixes-'))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  const store = new Store({ dataRoot })
  await store.init()
  return store
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

async function addModel(store, extra = {}) {
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'https://provider.test/v1',
    apiKey: 'secret-key', headers: { 'x-api-key': 'custom-secret', 'x-custom': 'private' }, enabled: true,
  })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' }, ...extra,
  })
}

function seenRequest(input, init) {
  const headers = new Headers(init?.headers)
  return {
    url: String(input), method: init?.method, redirect: init?.redirect,
    auth: headers.get('authorization'), apiKey: headers.get('x-api-key'),
    custom: headers.get('x-custom'), accept: headers.get('accept'), contentType: headers.get('content-type'),
  }
}

test('provider redirects are manual, preserve same-origin credentials, and refuse cross-origin hops', async t => {
  const store = await temporaryStore(t)
  await addModel(store)
  const seen = []
  const fetchImpl = async (input, init) => {
    const url = String(input)
    seen.push(seenRequest(input, init))
    if (url === 'https://provider.test/v1/images/generations') {
      return new Response(null, { status: 307, headers: { location: '/same' } })
    }
    if (url === 'https://provider.test/same') {
      return new Response(null, { status: 307, headers: { location: 'https://other.test/cross' } })
    }
    throw new Error(`cross-origin hop must never be fetched: ${url}`)
  }
  await assert.rejects(new ImageGenerator(store, undefined, { fetchImpl }).generate({ modelId: 'm', prompt: 'x', source: 'studio' }),
    error => error.code === 'CROSS_ORIGIN_REDIRECT')
  assert.equal(seen.length, 2, 'the cross-origin target is never requested')
  assert(seen.every(call => call.redirect === 'manual'))
  assert.equal(seen[0].auth, 'Bearer secret-key')
  assert.deepEqual(seen.map(call => [call.apiKey, call.custom, call.method, call.contentType]), [
    ['custom-secret', 'private', 'POST', 'application/json'],
    ['custom-secret', 'private', 'POST', 'application/json'],
  ])
})

test('cross-origin redirects refuse echoed query credentials without requesting the target', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'http-template', baseUrl: 'https://provider.test/v1',
    authIn: 'query', authQueryName: 'api_key', apiKey: 'QUERY_SECRET', enabled: true,
  })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    method: 'GET', fields: [], reference: { mode: 'none' },
  })
  const seen = []
  const fetchImpl = async input => {
    const url = new URL(String(input))
    seen.push(url.href)
    assert.equal(url.origin, 'https://provider.test', 'the other origin must never be requested')
    assert.equal(url.searchParams.get('api_key'), 'QUERY_SECRET')
    return new Response(null, { status: 302, headers: { location: 'https://other.test/final?api_key=QUERY_SECRET&keep=yes' } })
  }
  await assert.rejects(new ImageGenerator(store, undefined, { fetchImpl }).generate({ modelId: 'm', prompt: 'x', source: 'studio' }),
    error => error.code === 'CROSS_ORIGIN_REDIRECT')
  assert.equal(seen.length, 1)
})

test('poll requests apply the same redirect policy and reject a sixth redirect', async t => {
  const store = await temporaryStore(t)
  await addModel(store, {
    polling: {
      jobIdPath: 'id', statusPath: 'status', pollUrl: 'https://provider.test/v1/poll/{{jobId}}',
      successValues: ['done'], failureValues: ['failed'], intervalMs: 1, maxWaitMs: 1000,
    },
  })
  const seen = []
  const fetchImpl = async (input, init) => {
    const url = String(input)
    seen.push(seenRequest(input, init))
    if (url.endsWith('/images/generations')) return json({ id: 'job', status: 'pending' })
    if (url.endsWith('/poll/job')) return new Response(null, { status: 302, headers: { location: 'https://poll-other.test/status' } })
    throw new Error(`cross-origin poll redirect must never be fetched: ${url}`)
  }
  await assert.rejects(new ImageGenerator(store, undefined, { fetchImpl }).generate({ modelId: 'm', prompt: 'x', source: 'studio' }),
    error => error.code === 'CROSS_ORIGIN_REDIRECT')
  assert.equal(seen.length, 2)
  assert.deepEqual(seen.map(call => [call.auth, call.apiKey, call.custom]), [
    ['Bearer secret-key', 'custom-secret', 'private'],
    ['Bearer secret-key', 'custom-secret', 'private'],
  ])
  assert(seen.every(call => call.redirect === 'manual'))

  const limitedStore = await temporaryStore(t)
  await addModel(limitedStore)
  let calls = 0
  const loopingFetch = async () => {
    calls += 1
    return new Response(null, { status: 302, headers: { location: '/loop' } })
  }
  await assert.rejects(
    new ImageGenerator(limitedStore, undefined, { fetchImpl: loopingFetch }).generate({ modelId: 'm', prompt: 'x', source: 'studio' }),
    error => error.code === 'PROVIDER_REDIRECT_LIMIT',
  )
  assert.equal(calls, 6, 'initial request plus exactly five followed redirects')
})

test('DNS resolution has an independent timeout and cleans up abort listeners', async () => {
  const started = Date.now()
  await assert.rejects(
    resolveValidatedAddresses('slow.test', false, () => new Promise(() => {}), { timeoutMs: 20 }),
    error => error.code === 'UPSTREAM_TIMEOUT' && error.status === 408,
  )
  assert(Date.now() - started < 2000, 'a stuck resolver must not hold the request open')

  const controller = new AbortController()
  const reason = new DOMException('stop resolution', 'AbortError')
  const pending = resolveValidatedAddresses('cancel.test', false, () => new Promise(() => {}), { signal: controller.signal })
  controller.abort(reason)
  await assert.rejects(pending, error => error === reason)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)

  const timedController = new AbortController()
  await assert.rejects(
    resolveValidatedAddresses('slow.test', false, () => new Promise(() => {}), { timeoutMs: 5000, signal: timedController.signal }),
    error => error.code === 'UPSTREAM_TIMEOUT',
  )
  assert.equal(getEventListeners(timedController.signal, 'abort').length, 0)
})

test('requestImageHop times out during DNS without attempting a socket connection', async () => {
  let lookups = 0
  await assert.rejects(
    requestImageHop(new URL('http://never-resolves.test/image.png'), {
      allowPrivate: false, timeoutMs: 20, maxBytes: 1024,
      lookupImpl: async () => { lookups += 1; return new Promise(() => {}) },
    }),
    error => error.code === 'UPSTREAM_TIMEOUT' && error.status === 408,
  )
  assert.equal(lookups, 1)
})

async function seed(t) {
  const store = await temporaryStore(t)
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'seed', params: {}, source: 'studio' })
  return { store, image, file: path.join(store.getSettings().imageDirectory, image.fileName) }
}

test('deleteImage persists the new index before unlinking and rolls back on real unlink failure', async t => {
  const { store, image, file } = await seed(t)
  const originalPersist = store.persistGallery.bind(store)
  const observed = []
  store.persistGallery = async next => {
    if (next.length === 0 && observed.length === 0) {
      observed.push(await stat(file).then(() => 'file-present').catch(() => 'file-missing'))
      await originalPersist(next)
      await rename(file, `${file}.held`)
      await mkdir(file)
      return
    }
    await originalPersist(next)
  }
  t.after(() => store.persistGallery = originalPersist)
  await assert.rejects(store.deleteImage(image.id, true))
  assert.deepEqual(observed, ['file-present'], 'the file must still exist when the new index commits')
  assert.equal(store.getGalleryImage(image.id).fileName, image.fileName, 'failed unlink restores the in-memory index')
  assert.deepEqual(JSON.parse(await readFile(store.galleryFile, 'utf8')).map(item => item.id), [image.id])
})

test('deleteImage persistence failure preserves the file and index', async t => {
  const { store, image, file } = await seed(t)
  const originalPersist = store.persistGallery.bind(store)
  store.persistGallery = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) }
  t.after(() => store.persistGallery = originalPersist)
  await assert.rejects(store.deleteImage(image.id, true), error => error.code === 'ENOSPC')
  assert.deepEqual(await readFile(file), PNG_BYTES)
  assert.equal(store.getGalleryImage(image.id).id, image.id)
  assert.deepEqual(JSON.parse(await readFile(store.galleryFile, 'utf8')).map(item => item.id), [image.id])
})

test('deleteImage retains deleteFile=false and ENOENT semantics', async t => {
  const kept = await seed(t)
  const retained = await kept.store.deleteImage(kept.image.id, false)
  assert.equal(retained.fileDeleted, false)
  assert.equal(retained.notice, undefined)
  assert.deepEqual(await readFile(kept.file), PNG_BYTES)
  assert.throws(() => kept.store.getGalleryImage(kept.image.id), error => error.code === 'GALLERY_NOT_FOUND')

  const missing = await seed(t)
  await rm(missing.file)
  const removed = await missing.store.deleteImage(missing.image.id, true)
  assert.equal(removed.fileDeleted, false)
  assert.match(removed.notice, /already missing/)
  assert.equal(missing.store.getState().galleryTotal, 0)
})
