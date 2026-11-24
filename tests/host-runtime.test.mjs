import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises'
const host = await import(process.env.IMAGE_STUDIO_TEST_SOURCE === '1' ? '../src/host/index.ts' : '../lib/index.js')
const {
  Store,
  ImageGenerator,
  createHttpHandler,
  createImageStudio,
  deriveSessionImages,
  readSessionImages,
  detectImage,
  name,
  inject,
} = host

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')

async function temporaryRoot(t, prefix = 'image-studio-runtime-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function temporaryStore(t) {
  const store = new Store({ dataRoot: await temporaryRoot(t) })
  await store.init()
  return store
}

async function listen(t, handler) {
  const server = http.createServer((req, res) => Promise.resolve(handler(req, res)).catch(error => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: String(error) }))
  }))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}`
}

async function request(origin, route, options = {}) {
  const response = await fetch(`${origin}${route}`, options)
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : undefined }
}

function imageRef(id, name = `${id}.png`) {
  return { attachmentId: id, mediaType: 'image/png', bytes: PNG_BYTES.length, width: 1, height: 1, name }
}

test('real signatures are required; textual PNG declarations do not pass', () => {
  assert.deepEqual(detectImage(PNG_BYTES), { mediaType: 'image/png', width: 1, height: 1, extension: 'png' })
  assert.throws(() => detectImage(Buffer.from('not a png')), error => error.code === 'INVALID_IMAGE')
  assert.throws(() => detectImage(PNG_BYTES.subarray(0, 20)), error => error.code === 'INVALID_IMAGE')
})

test('explicit moveImages migrates the complete indexed gallery and keeps media URLs working', async t => {
  const store = await temporaryStore(t)
  const oldDirectory = store.getSettings().imageDirectory
  const first = await store.saveImage({ data: PNG_BYTES, prompt: 'one', params: {}, source: 'studio' })
  const second = await store.saveImage({ data: PNG_BYTES, prompt: 'two', params: {}, source: 'chat' })
  const oldFirst = path.join(oldDirectory, first.fileName)
  const oldSecond = path.join(oldDirectory, second.fileName)
  const newDirectory = path.join(store.dataRoot, 'custom-gallery')
  const result = await store.updateSettings({ imageDirectory: newDirectory, moveImages: true })
  assert.equal(result.movedImages, 2)
  assert.equal(result.settings.imageDirectory, newDirectory)
  assert.match(result.notice, /Moved 2/)
  assert.deepEqual(await readFile(path.join(newDirectory, first.fileName)), PNG_BYTES)
  assert.deepEqual(await readFile(path.join(newDirectory, second.fileName)), PNG_BYTES)
  await assert.rejects(stat(oldFirst), error => error.code === 'ENOENT')
  await assert.rejects(stat(oldSecond), error => error.code === 'ENOENT')
  assert.equal((await store.readMedia(first.fileName)).record.url, first.url)
  assert.equal(store.getGalleryImage(second.id).url, second.url)
})

test('directory conflict does not switch settings; moveImages=false preserves old files and warns', async t => {
  const store = await temporaryStore(t)
  const oldDirectory = store.getSettings().imageDirectory
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'keep', params: {}, source: 'studio' })
  const conflictDirectory = path.join(store.dataRoot, 'conflict')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(conflictDirectory, { recursive: true })
  await writeFile(path.join(conflictDirectory, image.fileName), 'do not overwrite')
  await assert.rejects(store.updateSettings({ imageDirectory: conflictDirectory, moveImages: true }), error => {
    assert.equal(error.code, 'IMAGE_MIGRATION_CONFLICT')
    return true
  })
  assert.equal(store.getSettings().imageDirectory, oldDirectory)
  assert.equal(await readFile(path.join(conflictDirectory, image.fileName), 'utf8'), 'do not overwrite')
  const warningDirectory = path.join(store.dataRoot, 'without-moving')
  const result = await store.updateSettings({ imageDirectory: warningDirectory, moveImages: false })
  assert.match(result.notice, /without moving files/)
  assert.deepEqual(await readFile(path.join(oldDirectory, image.fileName)), PNG_BYTES)
})

test('gallery scan imports direct image files, deletion can retain bytes, and traversal is refused', async t => {
  const store = await temporaryStore(t)
  const directory = store.getSettings().imageDirectory
  await writeFile(path.join(directory, 'import.png'), PNG_BYTES)
  await writeFile(path.join(directory, 'ignored.txt'), PNG_BYTES)
  const scan = await store.scan()
  assert.equal(scan.added, 1)
  const image = store.getState().gallery.find(item => item.fileName === 'import.png')
  assert.equal(image.source, 'import')
  await assert.rejects(store.readMedia('../import.png'), error => error.status === 403)
  const deletion = await store.deleteImage(image.id, false)
  assert.equal(deletion.fileDeleted, false)
  assert.deepEqual(await readFile(path.join(directory, 'import.png')), PNG_BYTES)
  await assert.rejects(store.readMedia('import.png'), error => error.code === 'MEDIA_NOT_INDEXED')
})

test('HTTP state redacts secrets, errors are consistent, and index-only DELETE is supported', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', apiKey: 'never-return-this', headers: { 'x-secret': 'also-private' }, enabled: true })
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'route', params: {}, source: 'studio' })
  const origin = await listen(t, createHttpHandler(store, new ImageGenerator(store), { requestRejection: () => undefined }))
  const state = await request(origin, '/image-studio/api/state')
  assert.equal(state.status, 200)
  assert.equal(state.body.ok, true)
  assert.equal(state.body.data.settings.providers[0].hasApiKey, true)
  assert.deepEqual(state.body.data.settings.providers[0].headerNames, ['x-secret'])
  assert(!JSON.stringify(state.body).includes('never-return-this'))
  assert(!JSON.stringify(state.body).includes('also-private'))
  const media = await fetch(`${origin}${image.url}`)
  assert.equal(media.status, 200)
  assert.equal(media.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), PNG_BYTES)
  const traversal = await request(origin, '/image-studio/media/..%2Fsettings.json')
  assert.equal(traversal.body.ok, false)
  assert.equal(typeof traversal.body.error.code, 'string')
  const deletion = await request(origin, `/image-studio/api/gallery/${image.id}?deleteFile=false`, { method: 'DELETE' })
  assert.equal(deletion.status, 200)
  assert.equal(deletion.body.data.fileDeleted, false)
  assert.deepEqual(await readFile(path.join(store.getSettings().imageDirectory, image.fileName)), PNG_BYTES)
  const badJson = await request(origin, '/image-studio/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{' })
  assert.equal(badJson.status, 400)
  assert.deepEqual(Object.keys(badJson.body), ['ok', 'error'])
  assert.equal(badJson.body.error.code, 'INVALID_JSON')
})

test('latest excludes injected user context while exact message can read a tool-role image', async () => {
  const refs = { A: imageRef('A'), B: imageRef('B'), C: imageRef('C') }
  const session = {
    id: 'session-test',
    deriveMessages() {
      return [
        { id: 'm1', role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment: refs.A }] },
        { id: 'm2', role: 'user', source: { kind: 'inject' }, content: [{ type: 'image', attachment: refs.B }] },
        { id: 'm3', role: 'tool', content: [{ type: 'image', attachment: refs.C }] },
      ]
    },
  }
  const calls = []
  const attachments = {
    async readImage(ref, signal) { calls.push({ ref, signal }); return { ref, data: PNG_BYTES } },
    async saveImage() { throw new Error('not used') },
  }
  const signal = new AbortController().signal
  const latest = await readSessionImages(session, attachments, { type: 'latest' }, signal)
  assert.equal(latest.length, 1)
  assert.equal(latest[0].entry.info.attachmentId, 'A')
  const toolMessage = await readSessionImages(session, attachments, { type: 'message', messageId: 'm3' }, signal)
  assert.equal(toolMessage[0].entry.info.attachmentId, 'C')
  assert(calls.every(call => call.signal === signal))
  const listed = await deriveSessionImages(session)
  assert.deepEqual(listed.map(entry => [entry.info.attachmentId, entry.info.latest]), [['A', true], ['B', false], ['C', false]])
  await assert.rejects(readSessionImages(session, attachments, { type: 'message', messageId: 'm', attachmentId: 'missing' }), /exactly matches/)
})

test('runtime registers four tools/routes and generate returns attachment render plus presentation metadata', async t => {
  const origin = await listen(t, async (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const registeredTools = new Map()
  const registeredRoutes = []
  let attachmentCounter = 0
  const attachments = {
    async saveImage(input) {
      attachmentCounter += 1
      return { attachmentId: `saved-${attachmentCounter}`, mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1, name: input.name }
    },
    async readImage(ref) { return { ref, data: PNG_BYTES } },
  }
  const ctx = {
    attachments,
    tools: { register(tool) { registeredTools.set(tool.name, tool); return () => registeredTools.delete(tool.name) } },
    webServer: { register(route) { registeredRoutes.push(route); return () => undefined } },
  }
  const dataRoot = await temporaryRoot(t, 'image-studio-tools-')
  const runtime = await createImageStudio(ctx, { dataRoot })
  t.after(() => runtime.dispose())
  assert.equal(name, 'dsh-image-studio')
  assert.deepEqual([...inject], ['tools', 'webServer', 'attachments'])
  assert.deepEqual([...registeredTools.keys()].sort(), ['image_studio_catalog', 'image_studio_gallery', 'image_studio_generate', 'image_studio_session_images'])
  assert.equal(registeredRoutes.length, 1)
  assert.equal(registeredRoutes[0].path, '/image-studio')
  assert.equal(Object.hasOwn(registeredRoutes[0], 'auth'), false)
  // The production runtime loads the packaged snapshot at startup for the manual
  // creation-page drawer; no ComfyUI process is involved and no AI tool exposes it.
  assert.equal(runtime.promptLibrary.entries.length, 3636)
  assert.equal(runtime.promptLibrary.presets.length, 2)
  assert.equal(registeredTools.has('image_studio_prompt_library'), false)
  // User preset edits persist next to settings.json, never in the packaged snapshot:
  // the bundled snapshot presets are only the initial baseline.
  const presetsFile = path.join(dataRoot, 'prompt-presets.json')
  assert.equal(runtime.promptLibrary.presetsFile, presetsFile)
  await assert.rejects(stat(presetsFile), error => error.code === 'ENOENT')
  await runtime.promptLibrary.savePreset('运行时预设', 'runtime preset text')
  const persistedPresets = JSON.parse(await readFile(presetsFile, 'utf8'))
  assert.equal(persistedPresets['运行时预设'], 'runtime preset text')
  assert.equal(Object.keys(persistedPresets).length, 3)
  assert.equal(runtime.promptLibrary.presets.length, 3)
  assert.equal(await runtime.promptLibrary.deletePreset('运行时预设'), true)
  assert.equal(runtime.promptLibrary.presets.length, 2)
  const manualPage = runtime.promptLibrary.query({ limit: 3 })
  assert.equal(manualPage.total, 3636)
  assert.equal(manualPage.entries.length, 3)
  assert.equal(manualPage.presets.length, 2)
  await runtime.store.addProvider({ id: 'p', name: 'Provider', protocol: 'openai-images', baseUrl: origin, apiKey: 'secret', enabled: true })
  await runtime.store.addModel({ id: 'm', providerId: 'p', name: 'Model', remoteName: 'remote', enabled: true, endpoint: '/images/generations', fields: [], reference: { mode: 'none' } })
  await runtime.store.updateSettings({ defaultModelId: 'm', autonomy: 'always' })
  const exec = { signal: new AbortController().signal, agent: { id: 'session-test', session: { id: 'session-test', deriveMessages: () => [] } } }
  const catalog = await registeredTools.get('image_studio_catalog').execute({}, exec)
  assert.equal(catalog.autonomy, 'always')
  assert.match(catalog.confirmation, /Always ask/)
  // Under "always" the first call is refused at execution level and yields a one-time token,
  // so the retry must prove the user was actually asked.
  const challenge = await registeredTools.get('image_studio_generate').execute({ prompt: 'tool image' }, exec).then(
    () => assert.fail('expected a confirmation challenge'),
    error => error,
  )
  assert.equal(challenge.code, 'CONFIRMATION_REQUIRED')
  const token = /"([A-Za-z0-9_-]{20,})"/.exec(challenge.message)?.[1]
  assert(token)
  const generated = await registeredTools.get('image_studio_generate').execute({ prompt: 'tool image', confirmationToken: token }, exec)
  assert(generated.images[0].attachment)
  assert.equal(generated.images[0].record.source, 'chat')
  assert.equal(generated.images[0].record.sessionId, 'session-test')
  const definition = registeredTools.get('image_studio_generate')
  const rendered = definition.output.render({}, generated)
  assert.equal(rendered[0].type, 'text')
  assert.equal(rendered[1].type, 'image')
  assert.deepEqual(rendered[1].attachment, generated.images[0].attachment)
  const meta = definition.output.presentationMeta({}, generated)
  assert.deepEqual(Object.keys(meta.images[0]).sort(), ['bytes', 'fileName', 'height', 'id', 'mediaType', 'modelName', 'prompt', 'url', 'width'])
  const gallery = await registeredTools.get('image_studio_gallery').execute({ query: 'tool image' }, exec)
  assert.equal(gallery.total, 1)
  assert.equal(gallery.images[0].id, generated.images[0].record.id)
  await assert.rejects(registeredTools.get('image_studio_generate').execute({
    prompt: 'forbidden', references: [{ type: 'upload', name: 'x.png', mediaType: 'image/png', data: PNG }],
  }, exec), error => error.code === 'UPLOAD_NOT_ALLOWED_FOR_AI')
})

test('rescanning unchanged files does not rewrite the gallery, but real changes are detected', async t => {
  const store = await temporaryStore(t)
  const directory = store.getSettings().imageDirectory
  await writeFile(path.join(directory, 'stable.png'), PNG_BYTES)
  const first = await store.scan()
  assert.deepEqual([first.added, first.updated], [1, 0])
  const before = await readFile(store.galleryFile, 'utf8')
  const second = await store.scan()
  assert.deepEqual([second.added, second.updated], [0, 0], 'an unchanged rescan updates nothing')
  assert.equal(await readFile(store.galleryFile, 'utf8'), before, 'an unchanged rescan must not rewrite the index')
  // A real byte change (same signature/dimensions, different length) is still indexed.
  await writeFile(path.join(directory, 'stable.png'), Buffer.concat([PNG_BYTES, Buffer.from([0, 0, 0, 0])]))
  const third = await store.scan()
  assert.deepEqual([third.added, third.updated], [0, 1])
  assert.equal(store.getState().galleryTotal, 1)
})

test('a default model must exist, be enabled, and belong to an enabled provider', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true })
  await store.addModel({ id: 'on', providerId: 'p', name: 'On', remoteName: 'on', enabled: true, fields: [], reference: { mode: 'none' } })
  await store.addModel({ id: 'off', providerId: 'p', name: 'Off', remoteName: 'off', enabled: false, fields: [], reference: { mode: 'none' } })

  await assert.rejects(store.updateSettings({ defaultModelId: 'off' }), error => {
    assert.equal(error.code, 'MODEL_NOT_FOUND')
    assert.match(error.message, /enabled provider/)
    return true
  })
  await assert.rejects(store.updateSettings({ defaultModelId: 'missing' }), error => error.code === 'MODEL_NOT_FOUND')

  await store.updateSettings({ defaultModelId: 'on' })
  assert.equal(store.getSettings().defaultModelId, 'on')
  // Disabling the model (or its provider) clears a default that is no longer usable.
  await store.updateModel('on', { enabled: false })
  assert.equal(store.getSettings().defaultModelId, undefined)
  await store.updateModel('on', { enabled: true })
  await store.updateSettings({ defaultModelId: 'on' })
  await store.updateProvider('p', { enabled: false })
  assert.equal(store.getSettings().defaultModelId, undefined)
  await assert.rejects(store.updateSettings({ defaultModelId: 'on' }), error => error.code === 'MODEL_NOT_FOUND')
})

test('provider deletion refuses without cascade and removes provider plus models in one transaction with cascade', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p1', name: 'P1', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true })
  await store.addProvider({ id: 'p2', name: 'P2', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:2', enabled: true })
  for (const [id, providerId] of [['a', 'p1'], ['b', 'p1'], ['c', 'p2']]) {
    await store.addModel({ id, providerId, name: id, remoteName: id, enabled: true, fields: [], reference: { mode: 'none' } })
  }
  await store.updateSettings({ defaultModelId: 'a' })

  await assert.rejects(store.deleteProvider('p1'), error => {
    assert.equal(error.code, 'PROVIDER_IN_USE')
    assert.equal(error.status, 409)
    return true
  })
  assert.equal(store.getSettings().providers.length, 2, 'a refused deletion must not remove the provider')
  assert.equal(store.getSettings().models.length, 3, 'a refused deletion must not remove models')

  const result = await store.deleteProvider('p1', { cascade: true })
  assert.equal(result.providerId, 'p1')
  assert.deepEqual(result.removedModelIds.sort(), ['a', 'b'])
  const settings = store.getSettings()
  assert.deepEqual(settings.providers.map(provider => provider.id), ['p2'])
  assert.deepEqual(settings.models.map(model => model.id), ['c'])
  assert.equal(settings.defaultModelId, undefined, 'a cascade delete must clear the removed default model')
  // The transaction is persisted as a single settings document.
  const persisted = JSON.parse(await readFile(store.settingsFile, 'utf8'))
  assert.deepEqual(persisted.providers.map(provider => provider.id), ['p2'])
  assert.equal(persisted.defaultModelId, undefined)
})

test('HTTP provider DELETE honours the declared cascade semantics', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p1', name: 'P1', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true })
  await store.addModel({ id: 'm', providerId: 'p1', name: 'M', remoteName: 'm', enabled: true, fields: [], reference: { mode: 'none' } })
  const origin = await listen(t, createHttpHandler(store, new ImageGenerator(store), { requestRejection: () => undefined }))

  const refused = await request(origin, '/image-studio/api/providers/p1', { method: 'DELETE' })
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error.code, 'PROVIDER_IN_USE')
  assert.equal(store.getSettings().models.length, 1)

  const removed = await request(origin, '/image-studio/api/providers/p1', {
    method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cascade: true }),
  })
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.body.data.removedModelIds, ['m'])
  assert.deepEqual(store.getSettings().providers, [])
  assert.deepEqual(store.getSettings().models, [])
})

test('paginated gallery API and galleryLimit state contract', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true })
  const model = await store.addModel({ id: 'm', providerId: 'p', name: 'Model', remoteName: 'm', enabled: true, fields: [], reference: { mode: 'none' } })
  const provider = store.getSettings().providers[0]
  const sources = ['studio', 'studio', 'chat', 'import']
  const prompts = ['alpha whale', 'beta whale', 'gamma whale', 'delta whale']
  const created = []
  for (let index = 0; index < prompts.length; index += 1) {
    const image = await store.saveImage({
      data: PNG_BYTES, prompt: prompts[index], params: {}, source: sources[index],
      ...index < 3 ? { model, provider } : {},
    })
    created.push(image)
    await new Promise(resolve => setTimeout(resolve, 2))
  }
  const origin = await listen(t, createHttpHandler(store, new ImageGenerator(store), { requestRejection: () => undefined }))

  // Legacy state contract: no parameter still returns the full gallery.
  const legacy = await request(origin, '/image-studio/api/state')
  assert.equal(legacy.status, 200)
  assert.equal(legacy.body.data.gallery.length, 4)
  assert.equal(legacy.body.data.galleryTotal, 4)

  const slim = await request(origin, '/image-studio/api/state?galleryLimit=0')
  assert.deepEqual(slim.body.data.gallery, [])
  assert.equal(slim.body.data.galleryTotal, 4)
  assert.equal(slim.body.data.settings.models.length, 1)
  const two = await request(origin, '/image-studio/api/state?galleryLimit=2')
  assert.equal(two.body.data.gallery.length, 2)
  assert.equal(two.body.data.galleryTotal, 4)

  const page = await request(origin, '/image-studio/api/gallery?limit=2&offset=0')
  assert.equal(page.status, 200)
  assert.deepEqual(Object.keys(page.body.data).sort(), ['images', 'limit', 'offset', 'total'])
  assert.equal(page.body.data.total, 4)
  assert.equal(page.body.data.offset, 0)
  assert.equal(page.body.data.limit, 2)
  assert.equal(page.body.data.images.length, 2)
  assert.equal(page.body.data.images[0].id, created[3].id, 'newest first')
  const rest = await request(origin, '/image-studio/api/gallery?offset=2')
  assert.equal(rest.body.data.limit, 60, 'limit defaults to 60')
  assert.equal(rest.body.data.images.length, 2)
  assert.deepEqual(
    [...page.body.data.images, ...rest.body.data.images].map(image => image.id).sort(),
    created.map(image => image.id).sort(),
    'pages cover the gallery exactly once',
  )

  // modelId matches the real stored id, not the display name.
  const byModel = await request(origin, '/image-studio/api/gallery?modelId=m')
  assert.equal(byModel.body.data.total, 3)
  assert(byModel.body.data.images.every(image => image.modelId === 'm'))
  const byName = await request(origin, '/image-studio/api/gallery?modelId=Model')
  assert.equal(byName.body.data.total, 0)
  const bySource = await request(origin, '/image-studio/api/gallery?source=chat')
  assert.equal(bySource.body.data.total, 1)
  const byQuery = await request(origin, '/image-studio/api/gallery?query=beta')
  assert.equal(byQuery.body.data.total, 1)
  const none = await request(origin, '/image-studio/api/gallery?limit=2&offset=99')
  assert.equal(none.body.data.images.length, 0)
  assert.equal(none.body.data.total, 4)

  const badLimit = await request(origin, '/image-studio/api/gallery?limit=0')
  assert.equal(badLimit.status, 400)
  assert.equal(badLimit.body.error.code, 'INVALID_INPUT')
  const badOffset = await request(origin, '/image-studio/api/gallery?offset=-1')
  assert.equal(badOffset.status, 400)
  const badSource = await request(origin, '/image-studio/api/gallery?source=elsewhere')
  assert.equal(badSource.status, 400)
  const badState = await request(origin, '/image-studio/api/state?galleryLimit=nope')
  assert.equal(badState.status, 400)
})
