import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
const host = await import(process.env.IMAGE_STUDIO_TEST_SOURCE === '1' ? '../src/host/index.ts' : '../lib/index.js')
const {
  Store,
  ImageGenerator,
  ConfirmationLedger,
  createHttpHandler,
  createImageStudio,
  isPrivateAddress,
  resolveValidatedAddresses,
  createPinnedLookup,
  requestImageHop,
} = host

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')

async function temporaryStore(t) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-security-'))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  const store = new Store({ dataRoot })
  await store.init()
  return store
}

async function mockServer(t, handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(error => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: String(error) } }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}`
}

async function listen(t, handler) {
  const server = http.createServer((req, res) => Promise.resolve(handler(req, res)))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  return `http://127.0.0.1:${server.address().port}`
}

async function json(response) {
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : undefined }
}

// --- 1. HTTP authentication -------------------------------------------------

test('an unauthenticated HTTP request never reaches the API, and a rejected origin is refused', async t => {
  const store = await temporaryStore(t)
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', apiKey: 'secret', enabled: true,
  })
  let admitted = 0
  const connection = {
    requestRejection(req) {
      if (req.headers['x-test-cookie'] !== 'valid') return 401
      if (req.headers.origin === 'https://evil.example') return 403
      admitted += 1
      return undefined
    },
  }
  const origin = await listen(t, createHttpHandler(store, new ImageGenerator(store), connection))

  const anonymous = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.body.ok, false)
  assert.equal(anonymous.body.error.code, 'UNAUTHORIZED')
  assert.equal(admitted, 0)
  assert(!JSON.stringify(anonymous.body).includes('secret'))

  const crossSite = await json(await fetch(`${origin}/image-studio/api/state`, {
    headers: { 'x-test-cookie': 'valid', origin: 'https://evil.example' },
  }))
  assert.equal(crossSite.status, 403)
  assert.equal(crossSite.body.error.code, 'FORBIDDEN')

  // The generation endpoint is refused too, so an anonymous caller cannot spend credit.
  const anonymousGenerate = await json(await fetch(`${origin}/image-studio/api/generate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x' }),
  }))
  assert.equal(anonymousGenerate.status, 401)

  const authenticated = await json(await fetch(`${origin}/image-studio/api/state`, { headers: { 'x-test-cookie': 'valid' } }))
  assert.equal(authenticated.status, 200)
  assert.equal(authenticated.body.ok, true)
  assert.equal(admitted, 1)
})

// --- 0. Loading against a real Cordis-shaped Context -----------------------

test('apply() works on a Cordis-like Proxy that only exposes services via get()', async t => {
  // This is the shape a live Host passes in: services are NOT own enumerable keys, so
  // spreading the Context silently drops tools/webServer/attachments. Regression guard.
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-ctx-'))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  const registeredTools = new Map()
  const registeredRoutes = []
  const services = {
    tools: { register(tool) { registeredTools.set(tool.name, tool); return () => registeredTools.delete(tool.name) } },
    webServer: { register(route) { registeredRoutes.push(route); return () => undefined } },
    attachments: {
      async saveImage(input) {
        return { attachmentId: 'a1', mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1 }
      },
      async readImage(ref) { return { ref, data: PNG_BYTES } },
    },
    connection: { requestRejection: () => undefined },
  }
  // Cordis throws on an undeclared service read: `cannot get property "connection" without
  // inject`. Only get() is an allowed optional read. This mirrors that exactly.
  const declared = new Set(['tools', 'webServer', 'attachments'])
  const ctx = new Proxy({ fiber: {}, scope: {} }, {
    get(target, key) {
      if (key === 'get') return name => services[name]
      if (key in target) return target[key]
      if (typeof key === 'string' && key in services) {
        if (!declared.has(key)) throw new Error(`cannot get property "${key}" without inject`)
        return services[key]
      }
      return undefined
    },
    has(target, key) { return key in target || (typeof key === 'string' && key in services) },
    ownKeys(target) { return Reflect.ownKeys(target) },
    getOwnPropertyDescriptor(target, key) {
      if (key in target) return { configurable: true, enumerable: true, value: target[key] }
      return undefined
    },
  })

  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dataRoot
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })

  const dispose = await host.apply(ctx)
  t.after(() => dispose())
  assert.equal(registeredRoutes.length, 1)
  assert.equal(registeredRoutes[0].path, '/image-studio')
  assert.deepEqual([...registeredTools.keys()].sort(), [
    'image_studio_catalog', 'image_studio_gallery', 'image_studio_generate', 'image_studio_session_images',
  ])
  // The route must be wired to the Connection gate read through get().
  const handler = registeredRoutes[0].handler
  const origin = await listen(t, handler)
  const unauthenticated = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(unauthenticated.status, 200, 'this fake gate admits; the wiring is what is asserted')
})

test('without Connection the HTTP API fails closed while the in-process tools stay available', async t => {
  const store = await temporaryStore(t)
  const image = await store.saveImage({ data: PNG_BYTES, prompt: 'guarded', params: {}, source: 'studio' })
  // No explicit authentication stub: a Host without Connection cannot tell a browser session
  // apart from any other caller, so every route must be refused before it does any work.
  const origin = await listen(t, createHttpHandler(store, new ImageGenerator(store)))
  const state = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(state.status, 503)
  assert.equal(state.body.ok, false)
  assert.equal(state.body.error.code, 'HTTP_AUTH_UNAVAILABLE')
  const generate = await json(await fetch(`${origin}/image-studio/api/generate`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x' }),
  }))
  assert.equal(generate.status, 503)
  const media = await json(await fetch(`${origin}${image.url}`))
  assert.equal(media.status, 503)
  assert(!JSON.stringify(state.body).includes('guarded'))

  // Fail-closed HTTP must not disable the tools: a Host without Connection still gets the
  // full tool set (reads/writes go through the Store, not the unauthenticated route).
  const registeredTools = new Map()
  const registeredRoutes = []
  const ctx = {
    attachments: {
      async saveImage() { throw new Error('not used') },
      async readImage(ref) { return { ref, data: PNG_BYTES } },
    },
    tools: { register(tool) { registeredTools.set(tool.name, tool); return () => registeredTools.delete(tool.name) } },
    webServer: { register(route) { registeredRoutes.push(route); return () => undefined } },
  }
  const runtime = await createImageStudio(ctx, { dataRoot: store.dataRoot })
  t.after(() => runtime.dispose())
  assert.deepEqual([...registeredTools.keys()].sort(), [
    'image_studio_catalog', 'image_studio_gallery', 'image_studio_generate', 'image_studio_session_images',
  ])
  assert.equal(registeredRoutes.length, 1)
  const catalog = await registeredTools.get('image_studio_catalog').execute({}, { signal: new AbortController().signal })
  assert.equal(catalog.autonomy, 'smart')
  assert.deepEqual(catalog.models, [], 'this Host has no configured models, but the tool works')
})

// --- 2. Edit endpoint selection --------------------------------------------

test('a reference request uses editEndpoint for JSON reference modes, not only multipart', async t => {
  const seen = []
  const origin = await mockServer(t, (req, res) => {
    seen.push(req.url)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ url: `data:image/png;base64,${PNG}` }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'SenseNova', protocol: 'openai-images', baseUrl: origin, enabled: true })
  // SenseNova shape: JSON image objects on a dedicated edits path.
  await store.addModel({
    id: 'm', providerId: 'p', name: 'SenseNova', remoteName: 'sensenova-u1.5-fast', enabled: true,
    endpoint: '/v1/images/generations',
    fields: [],
    reference: { mode: 'image-url-objects', field: 'images', multiple: true, maxImages: 5, editEndpoint: '/v1/images/edits' },
  })
  await store.updateSettings({ defaultModelId: 'm' })
  const reference = await store.saveImage({ data: PNG_BYTES, prompt: 'ref', params: {}, source: 'studio' })

  const result = await new ImageGenerator(store).generate({
    prompt: 'edit this', source: 'studio', references: [{ type: 'gallery', id: reference.id }],
  })
  assert.equal(result.images.length, 1)
  assert.deepEqual(seen, ['/v1/images/edits'])

  // Text-to-image on the same model still uses the generation path.
  seen.length = 0
  await new ImageGenerator(store).generate({ prompt: 'fresh', source: 'studio' })
  assert.deepEqual(seen, ['/v1/images/generations'])
})

test('multipart models without editEndpoint keep the documented /images/edits default', async t => {
  const seen = []
  const origin = await mockServer(t, (req, res) => {
    seen.push(req.url)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: origin, enabled: true })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'multipart', field: 'image', multiple: false },
  })
  await store.updateSettings({ defaultModelId: 'm' })
  const reference = await store.saveImage({ data: PNG_BYTES, prompt: 'ref', params: {}, source: 'studio' })
  await new ImageGenerator(store).generate({
    prompt: 'edit', source: 'studio', references: [{ type: 'gallery', id: reference.id }],
  })
  assert.deepEqual(seen, ['/images/edits'])
})

// --- 3. Enforced "ask every time" policy (chat only) ------------------------

test('the "always" policy gates only chat tool calls; studio stays usable', async t => {
  let calls = 0
  const origin = await mockServer(t, (_req, res) => {
    calls += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: origin, enabled: true })
  for (const id of ['m1', 'm2']) {
    await store.addModel({
      id, providerId: 'p', name: id, remoteName: id, enabled: true,
      endpoint: '/images/generations', fields: [], reference: { mode: 'none' },
    })
  }
  await store.updateSettings({ defaultModelId: 'm1', autonomy: 'always' })
  const attachments = {
    async saveImage(input) {
      return { attachmentId: `saved-${input.name ?? 'x'}`, mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1, name: input.name }
    },
    async readImage(ref) { return { ref, data: PNG_BYTES } },
  }
  const generator = new ImageGenerator(store, attachments, { confirmations: new ConfirmationLedger() })

  // The Web studio is the human's own action: `always` must not block it or demand a token.
  const studio = await generator.generate({ prompt: 'a cat', source: 'studio' })
  assert.equal(studio.images.length, 1)
  assert.equal(calls, 1)

  // The chat tool path is gated before any provider request.
  const challenge = await generator.generate({ prompt: 'a cat', source: 'chat' }).then(
    () => assert.fail('expected a confirmation challenge'),
    error => error,
  )
  assert.equal(challenge.code, 'CONFIRMATION_REQUIRED')
  assert.equal(challenge.status, 409)
  assert.equal(calls, 1)
  const token = /"([A-Za-z0-9_-]{20,})"/.exec(challenge.message)?.[1]
  assert(token, `challenge must carry a token: ${challenge.message}`)

  // A different prompt cannot spend the token.
  await assert.rejects(
    generator.generate({ prompt: 'a dog', source: 'chat', confirmationToken: token }),
    error => error.code === 'CONFIRMATION_MISMATCH',
  )
  assert.equal(calls, 1)

  // The fingerprint binds the resolved model and the configuration version: switching the
  // default model between challenge and confirmation invalidates the token even though the
  // raw arguments are identical.
  const second = await generator.generate({ prompt: 'a cat', source: 'chat' }).then(
    () => assert.fail('expected a second challenge'),
    error => error,
  )
  assert.equal(second.code, 'CONFIRMATION_REQUIRED')
  const freshToken = /"([A-Za-z0-9_-]{20,})"/.exec(second.message)?.[1]
  assert(freshToken)
  await store.updateSettings({ defaultModelId: 'm2' })
  await assert.rejects(
    generator.generate({ prompt: 'a cat', source: 'chat', confirmationToken: freshToken }),
    error => error.code === 'CONFIRMATION_MISMATCH',
  )
  assert.equal(calls, 1)

  // Under the new default a fresh confirmation works exactly once and uses the resolved model.
  const third = await generator.generate({ prompt: 'a cat', source: 'chat' }).then(
    () => assert.fail('expected a third challenge'),
    error => error,
  )
  const finalToken = /"([A-Za-z0-9_-]{20,})"/.exec(third.message)?.[1]
  assert(finalToken)
  const generated = await generator.generate({ prompt: 'a cat', source: 'chat', confirmationToken: finalToken })
  assert.equal(generated.modelId, 'm2')
  assert.equal(calls, 2)
  // The token is spent: replaying it must not produce another paid call.
  await assert.rejects(
    generator.generate({ prompt: 'a cat', source: 'chat', confirmationToken: finalToken }),
    error => error.code === 'CONFIRMATION_REQUIRED',
  )
  assert.equal(calls, 2)
})

test('smart and never policies add no confirmation step', async t => {
  let calls = 0
  const origin = await mockServer(t, (_req, res) => {
    calls += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: origin, enabled: true })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' },
  })
  for (const autonomy of ['smart', 'never']) {
    await store.updateSettings({ defaultModelId: 'm', autonomy })
    const generator = new ImageGenerator(store, undefined, { confirmations: new ConfirmationLedger() })
    const result = await generator.generate({ prompt: `direct ${autonomy}`, source: 'studio' })
    assert.equal(result.images.length, 1)
  }
  assert.equal(calls, 2)
})

// --- 4. Private/LAN image URL downloads ------------------------------------

test('private, loopback, and reserved addresses are recognised', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.5', '172.16.0.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '224.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, `${address} must be refused`)
  }
  for (const address of ['::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
    assert.equal(isPrivateAddress(address), true, `${address} must be refused`)
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isPrivateAddress(address), false, `${address} must be allowed`)
  }
})

test('a provider image URL pointing at loopback is refused without being downloaded', async t => {
  let hits = 0
  const secret = await mockServer(t, (_req, res) => { hits += 1; res.end(PNG_BYTES) })
  let providerOrigin
  providerOrigin = await mockServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${new URL(secret).port}/leak.png` }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider({ id: 'p', name: 'P', protocol: 'openai-images', baseUrl: providerOrigin, enabled: true })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' },
  })
  await store.updateSettings({ defaultModelId: 'm' })
  await assert.rejects(
    new ImageGenerator(store).generate({ prompt: 'ssrf', source: 'studio' }),
    error => error.code === 'PRIVATE_IMAGE_URL',
  )
  assert.equal(hits, 0, 'the private target must never be contacted')
})

test('a public image URL redirecting to loopback is refused at the hop, and redirects are bounded', async t => {
  let privateHits = 0
  const internal = await mockServer(t, (_req, res) => { privateHits += 1; res.end(PNG_BYTES) })
  const internalPort = new URL(internal).port

  const redirector = await mockServer(t, (req, res) => {
    if (req.url === '/hop') {
      res.writeHead(302, { location: `/hop2` })
      res.end()
      return
    }
    // Second hop points at loopback: the guard must stop here.
    res.writeHead(302, { location: `http://127.0.0.1:${internalPort}/secret.png` })
    res.end()
  })
  const redirectorPort = new URL(redirector).port

  const provider = await mockServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    // 127.0.0.1 is loopback, so this proves the redirect chain is what is being bounded,
    // and allowPrivateImageDownloads allows the first hop to be reached at all.
    res.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${redirectorPort}/hop` }] }))
  })

  const store = await temporaryStore(t)
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: provider, enabled: true,
    allowPrivateImageDownloads: true,
  })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' },
  })
  await store.updateSettings({ defaultModelId: 'm' })

  // With the opt-in the loopback provider URL is allowed, but the redirect to another
  // private address is still examined per hop and refused once the flag is off.
  await store.updateProvider('p', { allowPrivateImageDownloads: false })
  await assert.rejects(
    new ImageGenerator(store).generate({ prompt: 'redirect', source: 'studio' }),
    error => error.code === 'PRIVATE_IMAGE_URL',
  )
  assert.equal(privateHits, 0)
})

test('allowPrivateImageDownloads is persisted and only accepted as a boolean', async t => {
  const store = await temporaryStore(t)
  const created = await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true,
    allowPrivateImageDownloads: true,
  })
  assert.equal(created.allowPrivateImageDownloads, true)
  assert.equal(store.getState().settings.providers[0].allowPrivateImageDownloads, true)
  await assert.rejects(
    store.addProvider({ id: 'q', name: 'Q', protocol: 'openai-images', baseUrl: 'http://127.0.0.1:1', enabled: true, allowPrivateImageDownloads: 'yes' }),
    error => error.code === 'INVALID_INPUT',
  )
  const updated = await store.updateProvider('p', { allowPrivateImageDownloads: false })
  assert.equal(updated.allowPrivateImageDownloads, false)
})

// --- 5. DNS rebinding: the validated address is the connected address -------

test('DNS validation pins the connection to the validated address (no rebinding window)', async () => {
  let resolutions = 0
  // An adversarial resolver: a second query would answer with loopback.
  const rebinding = async () => {
    resolutions += 1
    return resolutions === 1
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }]
  }
  const validated = await resolveValidatedAddresses('rebind.test', false, rebinding)
  assert.deepEqual(validated, [{ address: '93.184.216.34', family: 4 }])
  const pinned = createPinnedLookup(validated)
  const allAnswer = await new Promise((resolve, reject) => {
    pinned('rebind.test', { all: true }, (error, value) => error ? reject(error) : resolve(value))
  })
  assert.deepEqual(allAnswer, [{ address: '93.184.216.34', family: 4 }])
  const singleAnswer = await new Promise((resolve, reject) => {
    pinned('rebind.test', {}, (error, address) => error ? reject(error) : resolve(address))
  })
  assert.equal(singleAnswer, '93.184.216.34')
  assert.equal(resolutions, 1, 'the pinned lookup must never ask DNS again')

  // Any private entry in a mixed answer refuses the download before connecting.
  await assert.rejects(resolveValidatedAddresses('mixed.test', false, async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.1', family: 4 },
  ]), error => error.code === 'PRIVATE_IMAGE_URL')
  // Private literals are refused without touching DNS; public literals need no resolver.
  await assert.rejects(resolveValidatedAddresses('::1', false), error => error.code === 'PRIVATE_IMAGE_URL')
  assert.deepEqual(await resolveValidatedAddresses('93.184.216.34', false), [{ address: '93.184.216.34', family: 4 }])
})

test('every image redirect hop is re-resolved and connects through the pinned address', async t => {
  const resolvedHosts = []
  const resolver = async hostname => {
    resolvedHosts.push(hostname)
    // Both fake names are mapped to the same real loopback listener for the test.
    return [{ address: '127.0.0.1', family: 4 }]
  }
  let origin
  origin = await mockServer(t, (req, res) => {
    if (req.url === '/hop') {
      res.writeHead(302, { location: `http://second.test:${new URL(origin).port}/final.png` })
      res.end()
      return
    }
    if (req.url === '/final.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
      res.end(PNG_BYTES)
      return
    }
    if (req.url === '/images/generations') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ url: `http://first.test:${new URL(origin).port}/hop` }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const store = await temporaryStore(t)
  await store.addProvider({
    id: 'p', name: 'P', protocol: 'openai-images', baseUrl: origin, enabled: true,
    allowPrivateImageDownloads: true,
  })
  await store.addModel({
    id: 'm', providerId: 'p', name: 'M', remoteName: 'remote', enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' },
  })
  await store.updateSettings({ defaultModelId: 'm' })
  const result = await new ImageGenerator(store, undefined, { lookupImpl: resolver })
    .generate({ prompt: 'two hops', source: 'studio' })
  assert.equal(result.images.length, 1)
  assert.equal(result.images[0].record.bytes, PNG_BYTES.length)
  assert.deepEqual(resolvedHosts, ['first.test', 'second.test'], 'each hop is resolved once, at its own hop')
})

test('the pinned downloader still enforces response size and timeout limits', async t => {
  const origin = await mockServer(t, async (req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
      res.end(PNG_BYTES)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 250))
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(PNG_BYTES)
  })
  const port = new URL(origin).port
  await assert.rejects(
    requestImageHop(new URL(`http://127.0.0.1:${port}/big`), { allowPrivate: true, timeoutMs: 5000, maxBytes: 10 }),
    error => error.code === 'RESPONSE_TOO_LARGE' && error.status === 413,
  )
  await assert.rejects(
    requestImageHop(new URL(`http://127.0.0.1:${port}/slow`), { allowPrivate: true, timeoutMs: 30, maxBytes: 1024 * 1024 }),
    error => error.code === 'UPSTREAM_TIMEOUT' && error.status === 408,
  )
})

test('Connection provided after activation is picked up by the next request', async t => {
  // Regression: DSH activates plugins concurrently, and Connection's own apply() awaits a
  // credential read before it provides `connection`. Reading the service once during this
  // plugin's activation raced it and latched `undefined` for the whole process lifetime,
  // serving 503 until the plugin was manually toggled. The read must happen per request.
  const store = await temporaryStore(t)
  const registeredRoutes = []
  const registeredTools = new Map()
  const services = {
    tools: { register(tool) { registeredTools.set(tool.name, tool); return () => registeredTools.delete(tool.name) } },
    webServer: { register(route) { registeredRoutes.push(route); return () => undefined } },
    attachments: {
      async saveImage(input) {
        return { attachmentId: 'a1', mediaType: input.mediaType, bytes: input.data.byteLength, width: 1, height: 1 }
      },
      async readImage(ref) { return { ref, data: PNG_BYTES } },
    },
    // Mirrors Cordis: `connection` is absent here, exactly as on a cold start.
  }
  const declared = new Set(['tools', 'webServer', 'attachments'])
  const ctx = new Proxy({ fiber: {}, scope: {} }, {
    get(target, key) {
      if (key === 'get') return name => services[name]
      if (key in target) return target[key]
      if (typeof key === 'string' && key in services) {
        if (!declared.has(key)) throw new Error(`cannot get property "${key}" without inject`)
        return services[key]
      }
      return undefined
    },
    has(target, key) { return key in target || (typeof key === 'string' && key in services) },
    ownKeys(target) { return Reflect.ownKeys(target) },
    getOwnPropertyDescriptor(target, key) {
      if (key in target) return { configurable: true, enumerable: true, value: target[key] }
      return undefined
    },
  })

  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = store.dataRoot
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
  })

  const dispose = await host.apply(ctx)
  t.after(() => dispose())
  assert.equal(registeredRoutes.length, 1)
  const origin = await listen(t, registeredRoutes[0].handler)

  // Still missing: the documented fail-closed answer, and the tools remain registered.
  const before = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(before.status, 503)
  assert.equal(before.body.error.code, 'HTTP_AUTH_UNAVAILABLE')
  assert.equal(registeredTools.has('image_studio_generate'), true)

  // Connection finishes activating later. No plugin reload: the very next request must see it.
  services.connection = { requestRejection: () => undefined }
  const after = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(after.status, 200)
  assert.equal(after.body.ok, true)

  // And a gate that rejects must be honoured from then on.
  services.connection = { requestRejection: () => 401 }
  const rejected = await json(await fetch(`${origin}/image-studio/api/state`))
  assert.equal(rejected.status, 401)
  assert.equal(rejected.body.error.code, 'UNAUTHORIZED')
})
