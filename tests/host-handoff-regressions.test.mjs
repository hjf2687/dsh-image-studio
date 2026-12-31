import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import {
  Store, ImageGenerator, ConfirmationLedger, CONFIRMATION_TTL_MS,
  requestImageHop, requestFingerprint, detectImage,
} from '../src/host/index.ts'

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')
const OTHER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const json = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })

async function temporaryStore(t) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-handoff-'))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  const store = new Store({ dataRoot })
  await store.init()
  return store
}

async function addModel(store, extra = {}) {
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'https://provider.test/v1',
    apiKey: 'HEADER_SECRET', headers: { 'x-api-key': 'CUSTOM_SECRET' }, enabled: true,
  })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' }, ...extra,
  })
}

function tokenFrom(error) {
  const match = /"([A-Za-z0-9_-]{20,})"/.exec(error.message)
  assert(match, error.message)
  return match[1]
}

function session(images) {
  return {
    id: 'session-a',
    deriveMessages() {
      return [{ id: 'msg', role: 'user', source: { kind: 'user' }, content: images.map((bytes, index) => ({
        type: 'image', attachment: { attachmentId: `a${index}`, mediaType: 'image/png', bytes: bytes.length, width: 1, height: 1 },
      })) }]
    },
  }
}

const noSaveAttachments = {
  async readImage(ref) { return { ref, data: PNG_BYTES } },
  async saveImage(input) {
    return { attachmentId: 'saved', mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1 }
  },
}

test('malicious jobId is rejected before polling and cannot leak header or query credentials', async t => {
  for (const authIn of ['header', 'query']) {
    const store = await temporaryStore(t)
    await store.addProvider({
      id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'https://provider.test/v1', enabled: true,
      apiKey: 'SECRET', authIn, authQueryName: 'api_key', headers: { 'x-api-key': 'CUSTOM' },
    })
    await store.addModel({
      id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
      endpoint: '/create', fields: [], reference: { mode: 'none' },
      polling: { jobIdPath: 'id', statusPath: 'status', pollUrl: '{{jobId}}', successValues: ['done'], failureValues: ['failed'], intervalMs: 1 },
    })
    const seen = []
    const generator = new ImageGenerator(store, undefined, { fetchImpl: async (input, init) => {
      seen.push({ url: String(input), headers: new Headers(init?.headers), auth: new Headers(init?.headers).get('authorization') })
      return json({ id: 'http://evil.test/collect', status: 'pending' })
    } })
    await assert.rejects(generator.generate({ modelId: 'm', prompt: 'x', source: 'studio' }), error => error.code === 'INVALID_PROVIDER_RESPONSE')
    assert.equal(seen.length, 1, 'only the create request is allowed')
    assert.equal(seen[0].url, authIn === 'query' ? 'https://provider.test/v1/create?api_key=SECRET' : 'https://provider.test/v1/create')
  }
})

test('polling accepts numeric and UUID ids, encodes components, and rejects cross-origin templates', async t => {
  for (const id of [4242, '550e8400-e29b-41d4-a716-446655440000']) {
    const store = await temporaryStore(t)
    await addModel(store, { polling: {
      jobIdPath: 'id', statusPath: 'status', pollUrl: '/poll/{{jobId}}', successValues: ['done'], failureValues: ['failed'], intervalMs: 1,
    } })
    const seen = []
    const generator = new ImageGenerator(store, undefined, { fetchImpl: async (input, init) => {
      const url = String(input)
      seen.push({ url, auth: new Headers(init?.headers).get('authorization') })
      return url.endsWith('/images/generations') ? json({ id, status: 'pending' }) : json({ id, status: 'done', data: [{ b64_json: PNG }] })
    } })
    await generator.generate({ modelId: 'm', prompt: 'x', source: 'studio' })
    assert.deepEqual(seen.map(item => item.url), [`https://provider.test/v1/images/generations`, `https://provider.test/v1/poll/${id}`])
    assert(seen.every(item => item.auth === 'Bearer HEADER_SECRET'))
  }
  const store = await temporaryStore(t)
  // A cross-origin absolute pollUrl is rejected at configuration time, before any charge.
  await assert.rejects(addModel(store, { polling: {
    jobIdPath: 'id', statusPath: 'status', pollUrl: 'https://evil.test/{{jobId}}', successValues: ['done'], failureValues: ['failed'], intervalMs: 1,
  } }), error => error.code === 'INVALID_INPUT')
})

test('cross-origin provider redirects are refused before the target is fetched', async t => {
  for (const status of [302, 307, 308]) {
    const store = await temporaryStore(t)
    await addModel(store)
    const seen = []
    const fetchImpl = async input => {
      seen.push(String(input))
      assert.equal(String(input), 'https://provider.test/v1/images/generations')
      return new Response(null, { status, headers: { location: 'http://127.0.0.1:1/collect' } })
    }
    await assert.rejects(new ImageGenerator(store, undefined, { fetchImpl }).generate({ modelId: 'm', prompt: 'private prompt', source: 'studio' }),
      error => error.code === 'CROSS_ORIGIN_REDIRECT')
    assert.equal(seen.length, 1)
  }
})

test('absolute cross-origin polling URLs fail validation and generation preflight', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'https://provider.test/v1', enabled: true })
  const base = { id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true, fields: [], reference: { mode: 'none' } }
  await assert.rejects(store.addModel({ ...base, polling: { jobIdPath: 'id', statusPath: 'status', pollUrl: 'https://other.test/poll', successValues: ['done'], failureValues: ['failed'] } }),
    error => error.code === 'INVALID_INPUT')
  await store.addModel({ ...base })
  // Simulate an older persisted configuration that predates validation.
  const settingsFile = store.settingsFile
  const persisted = JSON.parse(await readFile(settingsFile, 'utf8'))
  persisted.models[0].polling = { jobIdPath: 'id', statusPath: 'status', pollUrl: 'https://other.test/poll', successValues: ['done'], failureValues: ['failed'] }
  await import('node:fs/promises').then(fs => fs.writeFile(settingsFile, JSON.stringify(persisted)))
  const reloaded = new Store({ dataRoot: store.dataRoot })
  await reloaded.init()
  let calls = 0
  await assert.rejects(new ImageGenerator(reloaded, undefined, { fetchImpl: async () => { calls += 1; return json({}) } })
    .generate({ modelId: 'm', prompt: 'x', source: 'studio' }), error => error.code === 'INVALID_MODEL')
  assert.equal(calls, 0, 'invalid polling target is rejected before the create call')
})

test('configuration changes after token consumption prevent the paid request', async t => {
  const store = await temporaryStore(t)
  await addModel(store, { reference: { mode: 'data-url' } })
  await store.updateSettings({ autonomy: 'always' })
  const original = store.readGalleryReference.bind(store)
  let changed = false
  store.readGalleryReference = async id => {
    const value = await original(id)
    if (changed) {
      changed = false
      await store.updateProvider('p', { baseUrl: 'https://changed.test/v1', apiKey: 'NEW_SECRET' })
    }
    return value
  }
  const seed = await store.saveImage({ data: PNG_BYTES, prompt: 'seed', params: {}, source: 'studio' })
  let providerCalls = 0
  const generator = new ImageGenerator(store, noSaveAttachments, { confirmations: new ConfirmationLedger(), fetchImpl: async () => { providerCalls += 1; return json({ data: [{ b64_json: PNG }] }) } })
  const args = { modelId: 'm', prompt: 'x', source: 'chat', references: [{ type: 'gallery', id: seed.id }] }
  const challenge = await generator.generate(args).catch(error => error)
  assert.equal(challenge.code, 'CONFIRMATION_REQUIRED')
  changed = true
  await assert.rejects(generator.generate({ ...args, confirmationToken: tokenFrom(challenge) }), error => error.code === 'CONFIGURATION_CHANGED')
  assert.equal(providerCalls, 0)
})

test('latest references bind the actual selected attachment set and content', async t => {
  const store = await temporaryStore(t)
  await addModel(store, { reference: { mode: 'data-url', multiple: true, maxImages: 2 } })
  await store.updateSettings({ autonomy: 'always' })
  let images = [PNG_BYTES]
  const activeSession = { id: 's', deriveMessages: () => [{ id: 'message', role: 'user', source: { kind: 'user' }, content: images.map((data, index) => ({ type: 'image', attachment: { attachmentId: `a${index}`, mediaType: 'image/png', bytes: data.length, width: 1, height: 1 } })) }] }
  const attachments = { ...noSaveAttachments, async readImage(ref) { return { ref, data: images[Number(ref.attachmentId.slice(1))] } } }
  let providerCalls = 0
  const generator = new ImageGenerator(store, attachments, { confirmations: new ConfirmationLedger(), fetchImpl: async () => { providerCalls += 1; return json({ data: [{ b64_json: PNG }] }) } })
  const args = { modelId: 'm', prompt: 'x', source: 'chat', sessionId: activeSession.id, references: [{ type: 'latest' }] }
  const first = await generator.generate(args, { session: activeSession }).catch(error => error)
  assert.equal(first.code, 'CONFIRMATION_REQUIRED')
  images = [PNG_BYTES, PNG_BYTES]
  await assert.rejects(generator.generate({ ...args, confirmationToken: tokenFrom(first) }, { session: activeSession }), error => error.code === 'CONFIRMATION_MISMATCH')
  const second = await generator.generate(args, { session: activeSession }).catch(error => error)
  const secondToken = tokenFrom(second)
  images = [PNG_BYTES]
  await assert.rejects(generator.generate({ ...args, confirmationToken: secondToken }, { session: activeSession }), error => error.code === 'CONFIRMATION_MISMATCH')
  assert.equal(providerCalls, 0)
})

test('latest expansion stops before reading beyond maxImages', async t => {
  const store = await temporaryStore(t)
  await addModel(store, { reference: { mode: 'data-url', multiple: true, maxImages: 1 } })
  let reads = 0
  const attachments = { ...noSaveAttachments, async readImage(ref) { reads += 1; return { ref, data: PNG_BYTES } } }
  const generator = new ImageGenerator(store, attachments)
  await assert.rejects(generator.generate({ modelId: 'm', prompt: 'x', source: 'chat', references: [{ type: 'latest' }] }, { session: session([PNG_BYTES, PNG_BYTES, PNG_BYTES]) }), error => error.code === 'TOO_MANY_REFERENCES')
  assert.equal(reads, 0)
})

test('multi-image validation is atomic and gallery index publication rolls back on failure', async t => {
  const store = await temporaryStore(t)
  await addModel(store)
  const generator = new ImageGenerator(store, undefined, { fetchImpl: async () => json({ data: [{ b64_json: PNG }, { b64_json: Buffer.from('not an image').toString('base64') }] }) })
  await assert.rejects(generator.generate({ modelId: 'm', prompt: 'x', source: 'studio' }), error => error.code === 'INVALID_IMAGE')
  assert.equal(store.getState().galleryTotal, 0)
  assert.deepEqual(await readdir(store.getSettings().imageDirectory), [])

  const valid = new ImageGenerator(store, undefined, { fetchImpl: async () => json({ data: [{ b64_json: PNG }, { b64_json: PNG }] }) })
  const originalPersist = store.persistGallery.bind(store)
  store.persistGallery = async () => { throw new Error('simulated index failure') }
  t.after(() => { store.persistGallery = originalPersist })
  await assert.rejects(valid.generate({ modelId: 'm', prompt: 'x', source: 'studio' }), /simulated index failure/)
  assert.equal(store.getState().galleryTotal, 0)
  assert.deepEqual(await readdir(store.getSettings().imageDirectory), [], 'published files roll back with the index')
})

test('confirmation ledger supports TTL boundaries and cross-session rejection', () => {
  let now = 1000
  const ledger = new ConfirmationLedger({ now: () => now })
  const { token, expiresAt } = ledger.issue({ fingerprint: 'f', sessionId: 'a' })
  assert.equal(expiresAt, 1000 + CONFIRMATION_TTL_MS)
  assert.throws(() => ledger.consume({ token, fingerprint: 'f', sessionId: 'b' }), error => error.code === 'CONFIRMATION_MISMATCH')
  ledger.issue({ fingerprint: 'f', sessionId: 'a' })
  now += CONFIRMATION_TTL_MS
  const fresh = ledger.issue({ fingerprint: 'f', sessionId: 'a' })
  now += CONFIRMATION_TTL_MS
  assert.throws(() => ledger.consume({ token: fresh.token, fingerprint: 'f', sessionId: 'a' }), error => error.code === 'CONFIRMATION_EXPIRED')
})

test('upload fingerprints distinguish equal-length content and resolved refs are content-bound', () => {
  const request = { prompt: 'x', source: 'studio', references: [{ type: 'upload', name: 'x.png', mediaType: 'image/png', data: PNG }] }
  const changed = structuredClone(request)
  changed.references[0].data = Buffer.alloc(Buffer.from(PNG, 'base64').length, 1).toString('base64')
  assert.notEqual(requestFingerprint(request), requestFingerprint(changed))
  const ref = data => ({ data, mediaType: 'image/png', name: 'x', label: 'latest:m:a' })
  assert.notEqual(requestFingerprint(request, { modelId: 'm', providerId: 'p', params: {}, configVersion: 1, resolvedReferences: [ref(PNG_BYTES)] }),
    requestFingerprint(request, { modelId: 'm', providerId: 'p', params: {}, configVersion: 1, resolvedReferences: [ref(new Uint8Array(PNG_BYTES).reverse())] }))
})

test('saveImage creates a bounded JPEG thumbnail and deletion removes both files', async t => {
  const store = await temporaryStore(t)
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'x', params: {}, source: 'studio' })
  assert(image.thumbnailUrl)
  assert.equal(image.thumbnailWidth, 1)
  assert.equal(image.thumbnailHeight, 1)
  const thumb = await store.readThumbnail(image.fileName)
  assert(thumb)
  assert.equal(detectImage(thumb.data).mediaType, 'image/jpeg')
  assert(thumb.data.length < 1024 * 1024)
  assert.deepEqual(await readFile(path.join(store.getSettings().imageDirectory, image.fileName)), PNG_BYTES)
  const removed = await store.deleteImage(image.id, true)
  assert.equal(removed.fileDeleted, true)
  assert.deepEqual(await readdir(store.getSettings().imageDirectory), [])
})

test('thumbnail route serves JPEG and falls back to the original if derivative is missing', async t => {
  const store = await temporaryStore(t)
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'x', params: {}, source: 'studio' })
  const { createHttpHandler } = await import('../src/host/index.ts')
  const handler = createHttpHandler(store, new ImageGenerator(store), { requestRejection: () => undefined })
  async function get(route) {
    const server = http.createServer((req, res) => { void handler(req, res) })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`)
      return { status: response.status, type: response.headers.get('content-type'), data: new Uint8Array(await response.arrayBuffer()) }
    } finally { await new Promise(resolve => server.close(resolve)) }
  }
  const normal = await get(image.thumbnailUrl)
  assert.equal(normal.status, 200)
  assert.equal(normal.type, 'image/jpeg')
  assert.equal(detectImage(normal.data).mediaType, 'image/jpeg')
  const thumbName = `${image.fileName}.thumb.jpg`
  await rm(path.join(store.getSettings().imageDirectory, thumbName))
  const fallback = await get(image.thumbnailUrl)
  assert.equal(fallback.type, 'image/png')
  assert.deepEqual(fallback.data, new Uint8Array(PNG_BYTES))
})

test('scan repairs a missing or corrupt thumbnail derivative without bumping metadata', async t => {
  const store = await temporaryStore(t)
  const directory = store.getSettings().imageDirectory

  const missing = await store.saveImage({ data: PNG_BYTES, prompt: 'x', params: {}, source: 'studio' })
  await rm(path.join(directory, `${missing.fileName}.thumb.jpg`))
  assert.equal(await store.readThumbnail(missing.fileName), undefined)
  const repaired = await store.scan()
  assert.equal(repaired.updated, 0, 'metadata remains unchanged while the derivative is repaired')
  assert(await store.readThumbnail(missing.fileName))

  const corrupt = await store.saveImage({ data: PNG_BYTES, prompt: 'y', params: {}, source: 'studio' })
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(directory, `${corrupt.fileName}.thumb.jpg`), 'not a jpeg'))
  assert.equal(await store.readThumbnail(corrupt.fileName), undefined, 'a non-JPEG derivative is treated as absent')
  await store.scan()
  const thumb = await store.readThumbnail(corrupt.fileName)
  assert(thumb)
  assert.equal(detectImage(thumb.data).mediaType, 'image/jpeg')
})

test('batch write failure cleans up partially created original and thumbnail files', async t => {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-write-failure-'))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  const fs = await import('node:fs/promises')
  const store = new Store({ dataRoot, writeFileImpl: async (file, data, options) => {
    await fs.writeFile(file, data, options)
    if (String(file).endsWith('.png') && (await fs.readdir(store.getSettings().imageDirectory)).length >= 2) {
      throw Object.assign(new Error('simulated ENOSPC after partial write'), { code: 'ENOSPC' })
    }
  } })
  await store.init()
  await assert.rejects(store.saveImages([
    { data: PNG_BYTES, prompt: 'one', params: {}, source: 'studio' },
    { data: PNG_BYTES, prompt: 'two', params: {}, source: 'studio' },
  ]), error => error.code === 'ENOSPC')
  assert.equal(store.getState().galleryTotal, 0)
  assert.deepEqual(await readdir(store.getSettings().imageDirectory), [])
})

test('redirect download closes the response instead of draining an endless body', async t => {
  let bytesSent = 0
  let closed = false
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { location: '/next' })
    res.write(Buffer.alloc(64 * 1024, 1))
    const timer = setInterval(() => {
      if (res.destroyed || res.writableEnded) { clearInterval(timer); return }
      bytesSent += res.write(Buffer.alloc(64 * 1024, 1)) ? 64 * 1024 : 0
    }, 2)
    res.on('close', () => { closed = true; clearInterval(timer) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const result = await requestImageHop(new URL(`http://127.0.0.1:${server.address().port}/redirect`), { allowPrivate: true, timeoutMs: 500, maxBytes: 1024 })
  assert.equal(result.status, 302)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert(closed)
  assert(bytesSent < 512 * 1024)
})

test('Content-Length overflow cancels a provider response body before throwing 413', { timeout: 5000 }, async t => {
  let cancelled = false
  const headers = { get: name => name === 'content-length' ? '999999999' : null }
  const response = {
    status: 200, ok: true,
    headers,
    body: { cancel: async () => { cancelled = true }, getReader() { return { read: async () => ({ done: true }), cancel: async () => {}, releaseLock() {} } } },
  }
  const store = await temporaryStore(t)
  await addModel(store, { response: { type: 'binary' } })
  response.body.getReader = () => { throw new Error('getReader must not be called after an oversized Content-Length') }
  await assert.rejects(new ImageGenerator(store, undefined, { fetchImpl: async () => response }).generate({ modelId: 'm', prompt: 'x', source: 'studio' }), error => error.code === 'RESPONSE_TOO_LARGE' && error.status === 413)
  assert(cancelled)
})
