import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
const host = await import(process.env.IMAGE_STUDIO_TEST_SOURCE === '1' ? '../src/host/index.ts' : '../lib/index.js')
const {
  Store,
  ImageGenerator,
  validateParams,
  applyApiFields,
  renderTemplate,
} = host

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const PNG_BYTES = Buffer.from(PNG, 'base64')

async function temporaryStore(t) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'image-studio-generation-'))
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
  const address = server.address()
  return `http://127.0.0.1:${address.port}`
}

async function jsonBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

function provider(id, baseUrl, extra = {}) {
  return { id, name: id, protocol: 'openai-images', baseUrl, apiKey: 'test-secret', enabled: true, ...extra }
}

function model(id, providerId, extra = {}) {
  return {
    id, providerId, name: id, remoteName: `remote-${id}`, enabled: true,
    endpoint: '/images/generations', fields: [], reference: { mode: 'none' }, ...extra,
  }
}

test('dynamic params validate defaults/ranges and nested apiName; templates preserve native values', () => {
  const definition = model('dynamic', 'p', {
    fields: [
      { key: 'count', apiName: 'params.n', label: 'Count', type: 'integer', required: true, min: 1, max: 4, step: 1 },
      { key: 'size', apiName: 'params.size', label: 'Size', type: 'size', defaultValue: '1024x1024' },
      { key: 'quality', apiName: 'quality', label: 'Quality', type: 'select', options: [{ label: 'High', value: 'high' }] },
    ],
  })
  const params = validateParams(definition, { count: 2 })
  assert.deepEqual(params, { count: 2, size: '1024x1024' })
  assert.deepEqual(applyApiFields(definition, params), { params: { n: 2, size: '1024x1024' } })
  assert.throws(() => validateParams(definition, { count: 5 }), /exceeds its maximum/)
  assert.throws(() => validateParams(definition, { count: 1, unknown: true }), /Unknown model parameter/)
  assert.throws(() => validateParams(definition, {}), /Missing required/)
  const rendered = renderTemplate({
    model: '{{model}}', prompt: 'draw {{prompt}}', count: '{{param:count}}',
    optional: '{{param:missing}}', references: '{{references}}',
  }, { model: 'm', prompt: 'cat', params: { count: 2 }, references: ['data:image/png;base64,abc'] })
  assert.deepEqual(rendered, {
    model: 'm', prompt: 'draw cat', count: 2,
    references: ['data:image/png;base64,abc'],
  })
})

test('OpenAI Images Base64 generation authenticates, detects bytes, and saves one gallery image', async t => {
  const requests = []
  const origin = await mockServer(t, async (req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization, body: await jsonBody(req) })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('openai', `${origin}/v1`))
  await store.addModel(model('base', 'openai', {
    fields: [{ key: 'n', apiName: 'n', label: 'Count', type: 'integer', defaultValue: 1, min: 1, max: 2 }],
  }))
  const generator = new ImageGenerator(store)
  const result = await generator.generate({ modelId: 'base', prompt: 'a small whale', source: 'studio' })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/v1/images/generations')
  assert.equal(requests[0].auth, 'Bearer test-secret')
  assert.deepEqual(requests[0].body, { n: 1, model: 'remote-base', prompt: 'a small whale' })
  assert.equal(result.images.length, 1)
  const record = result.images[0].record
  assert.equal(record.mediaType, 'image/png')
  assert.equal(record.width, 1)
  assert.equal(record.height, 1)
  assert.deepEqual(await readFile(path.join(store.getSettings().imageDirectory, record.fileName)), PNG_BYTES)
  assert.equal(store.getState().gallery.length, 1)
  assert.equal(store.getState().gallery[0].id, record.id)
  assert(!JSON.stringify(store.getState()).includes('test-secret'))
})

test('gallery references become image-url-objects with nested request/response paths', async t => {
  let captured
  const origin = await mockServer(t, async (req, res) => {
    captured = await jsonBody(req)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ params: { images: [{ encoded: PNG }] } }))
  })
  const store = await temporaryStore(t)
  const seed = await store.saveImage({ data: PNG_BYTES, prompt: 'seed', params: {}, source: 'studio' })
  await store.addProvider(provider('template', origin, { protocol: 'http-template' }))
  await store.addModel(model('reference', 'template', {
    endpoint: '/generate',
    reference: { mode: 'image-url-objects', field: 'params.images', multiple: true, maxImages: 2 },
    bodyTemplate: { model: '{{model}}', prompt: '{{prompt}}', also: '{{references}}' },
    response: { imagesPath: 'params.images', base64Path: 'encoded' },
  }))
  const generator = new ImageGenerator(store)
  const result = await generator.generate({
    modelId: 'reference', prompt: 'use the gallery seed', source: 'studio',
    references: [{ type: 'gallery', id: seed.id, role: 'character' }],
  })
  const expected = { image_url: `data:image/png;base64,${PNG}` }
  assert.deepEqual(captured.params.images, [expected])
  assert.deepEqual(captured.also, [expected])
  assert.equal(result.images[0].record.references[0].type, 'gallery')
  assert.equal(result.images[0].record.references[0].role, 'character')
})

test('GET model maps model/prompt/dynamic fields to query and query-auth; binary response saves directly', async t => {
  let captured
  const origin = await mockServer(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    captured = { url: new URL(req.url, origin), auth: req.headers.authorization, body: Buffer.concat(chunks).toString() }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PNG_BYTES.length })
    res.end(PNG_BYTES)
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('nai', `${origin}/api`, {
    protocol: 'http-template', authIn: 'query', authQueryName: 'key', apiKey: 'query-secret',
  }))
  await store.addModel(model('get-binary', 'nai', {
    method: 'GET', endpoint: '/generate', promptField: 'input.text', modelField: 'input.model',
    fields: [{ key: 'size', apiName: 'params.size', label: 'Size', type: 'size', defaultValue: '1024x1024' }],
    response: { type: 'binary' },
  }))
  const result = await new ImageGenerator(store).generate({ modelId: 'get-binary', prompt: 'query auth', source: 'studio' })
  assert.equal(captured.url.pathname, '/api/generate')
  assert.equal(captured.url.searchParams.get('key'), 'query-secret')
  assert.equal(captured.url.searchParams.get('input.text'), 'query auth')
  assert.equal(captured.url.searchParams.get('input.model'), 'remote-get-binary')
  assert.equal(captured.url.searchParams.get('params.size'), '1024x1024')
  assert.equal(captured.auth, undefined)
  assert.equal(captured.body, '')
  assert.equal(result.images[0].record.mediaType, 'image/png')
})

test('markdown response extracts an image URL and downloads without forwarding provider auth', async t => {
  const downloads = []
  const origin = await mockServer(t, async (req, res) => {
    if (req.url === '/chat') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: `done ![result](${origin}/result.png)` } }] }))
      return
    }
    downloads.push({ url: req.url, auth: req.headers.authorization })
    res.writeHead(200, { 'content-type': 'image/png' })
    res.end(PNG_BYTES)
  })
  const store = await temporaryStore(t)
  // The mock provider lives on loopback, so the guarded downloader must be told this is intended.
  await store.addProvider(provider('markdown', origin, { protocol: 'http-template', allowPrivateImageDownloads: true }))
  await store.addModel(model('chat', 'markdown', {
    endpoint: '/chat',
    bodyTemplate: { model: '{{model}}', messages: [{ role: 'user', content: '{{prompt}}' }] },
    response: { type: 'markdown', imagesPath: 'choices.0.message.content' },
  }))
  const result = await new ImageGenerator(store).generate({ modelId: 'chat', prompt: 'markdown please', source: 'studio' })
  assert.equal(result.images.length, 1)
  assert.deepEqual(downloads, [{ url: '/result.png', auth: undefined }])
})

test('asynchronous polling follows jobId and nested success response', async t => {
  let polls = 0
  const origin = await mockServer(t, async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url === '/generate') {
      res.end(JSON.stringify({ id: 'job-1', status: 'pending' }))
    } else if (req.url === '/jobs/job-1') {
      polls += 1
      res.end(JSON.stringify({ id: 'job-1', status: 'done', result: { images: [{ url: `data:image/png;base64,${PNG}` }] } }))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('polling', origin, { protocol: 'http-template' }))
  await store.addModel(model('async', 'polling', {
    endpoint: '/generate', response: { imagesPath: 'result.images', urlPath: 'url' },
    polling: { jobIdPath: 'id', statusPath: 'status', pollUrl: '/jobs/{{jobId}}', successValues: ['done'], failureValues: ['failed'], intervalMs: 1, maxWaitMs: 1000 },
  }))
  const result = await new ImageGenerator(store).generate({ modelId: 'async', prompt: 'poll', source: 'studio' })
  assert.equal(polls, 1)
  assert.equal(result.images[0].record.bytes, PNG_BYTES.length)
})

test('polling reuses the job id when create and poll responses nest it differently', async t => {
  // Real-world shape (lk888 tt-image-2.6): the create response puts the id at
  // `data.task_id`, while every poll response carries it at top-level `task_id`.
  // A single configured path can only match one of them, so the id seen first is reused.
  let polls = 0
  const origin = await mockServer(t, async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    if (req.url === '/submit') {
      res.end(JSON.stringify({ data: { task_id: 4242 } }))
      return
    }
    if (req.url === '/status?task_id=4242') {
      polls += 1
      const done = polls >= 2
      res.end(JSON.stringify({
        task_id: 4242,
        state: done ? 'success' : 'running',
        result_urls: done ? [`data:image/png;base64,${PNG}`] : [],
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('shape', origin, { protocol: 'http-template' }))
  await store.addModel(model('async-shape', 'shape', {
    endpoint: '/submit', response: { imagesPath: 'result_urls' },
    polling: {
      jobIdPath: 'data.task_id', statusPath: 'state',
      pollUrl: '/status?task_id={{jobId}}',
      successValues: ['success'], failureValues: ['failed'],
      intervalMs: 1, maxWaitMs: 2000,
    },
  }))
  const result = await new ImageGenerator(store).generate({ modelId: 'async-shape', prompt: 'two nests', source: 'studio' })
  assert.equal(result.images[0].record.bytes, PNG_BYTES.length)
  assert.equal(polls, 2)
})

test('clearing bodyTemplate and polling returns to standard field mapping', async t => {
  const requests = []
  const origin = await mockServer(t, async (req, res) => {
    requests.push({ url: req.url, body: await jsonBody(req) })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ b64_json: PNG }] }))
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('template', origin, { protocol: 'http-template' }))
  // A new model saved by the Web editor carries `bodyTemplate: null` / `polling: null`
  // whenever its optional textareas are empty; those must mean "absent", not a value.
  const created = await store.addModel(model('fresh', 'template', { bodyTemplate: null, polling: null }))
  assert.equal(created.bodyTemplate, undefined)
  assert.equal(created.polling, undefined)

  await store.addModel(model('m', 'template', {
    endpoint: '/generate',
    bodyTemplate: { marker: 'custom', prompt: '{{prompt}}' },
    response: { imagesPath: 'data' },
  }))
  await new ImageGenerator(store).generate({ modelId: 'm', prompt: 'first', source: 'studio' })
  assert.deepEqual(requests.at(-1).body, { marker: 'custom', prompt: 'first' })

  // Emptying the template textarea (null) removes it and falls back to standard mapping.
  const cleared = await store.updateModel('m', { bodyTemplate: null })
  assert.equal(cleared.bodyTemplate, undefined)
  await new ImageGenerator(store).generate({ modelId: 'm', prompt: 'second', source: 'studio' })
  assert.deepEqual(requests.at(-1).body, { model: 'remote-m', prompt: 'second' })

  // The same applies to an explicitly empty template object.
  await store.updateModel('m', { bodyTemplate: { prompt: '{{prompt}}' } })
  await store.updateModel('m', { bodyTemplate: {} })
  assert.equal(store.getState().settings.models.find(item => item.id === 'm').bodyTemplate, undefined)

  // Polling can be added and, previously impossible, cleared again.
  await store.updateModel('m', {
    polling: {
      jobIdPath: 'id', statusPath: 'status', pollUrl: '/jobs/{{jobId}}',
      successValues: ['done'], failureValues: ['failed'],
    },
  })
  assert.equal(store.getState().settings.models.find(item => item.id === 'm').polling.jobIdPath, 'id')
  const withoutPolling = await store.updateModel('m', { polling: null })
  assert.equal(withoutPolling.polling, undefined)
  assert.equal(store.getState().settings.models.find(item => item.id === 'm').polling, undefined)
})

test('an injected fetch still drives provider calls and image downloads', async t => {
  const seen = []
  const fetchImpl = async (input, init) => {
    const url = String(input)
    seen.push({ url, method: init?.method ?? 'GET' })
    if (url === 'http://127.0.0.1:9/images/generations') {
      return new Response(JSON.stringify({ data: [{ url: 'https://93.184.216.34/generated.png' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    }
    if (url === 'https://93.184.216.34/generated.png') {
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
    }
    throw new Error(`unexpected URL ${url}`)
  }
  const store = await temporaryStore(t)
  await store.addProvider(provider('p', 'http://127.0.0.1:9'))
  await store.addModel(model('m', 'p'))
  // No real socket is involved: the injected fetch double keeps the previous test semantics
  // for provider calls and for the guarded image download.
  const result = await new ImageGenerator(store, undefined, { fetchImpl }).generate({ modelId: 'm', prompt: 'injected', source: 'studio' })
  assert.equal(result.images.length, 1)
  assert.deepEqual(seen.map(entry => entry.url), [
    'http://127.0.0.1:9/images/generations',
    'https://93.184.216.34/generated.png',
  ])
  assert.equal(result.images[0].record.bytes, PNG_BYTES.length)
})

test('provider failures are redacted and non-image Base64 is rejected without indexing', async t => {
  let mode = 'error'
  const origin = await mockServer(t, async (_req, res) => {
    if (mode === 'error') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad test-secret; Authorization: test-secret; Bearer test-secret' } }))
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }))
    }
  })
  const store = await temporaryStore(t)
  await store.addProvider(provider('errors', origin))
  await store.addModel(model('failure', 'errors'))
  const generator = new ImageGenerator(store)
  await assert.rejects(generator.generate({ modelId: 'failure', prompt: 'fail', source: 'studio' }), error => {
    assert.equal(error.code, 'PROVIDER_HTTP_ERROR')
    assert(!error.message.includes('test-secret'))
    assert(error.message.includes('[redacted]'))
    return true
  })
  mode = 'invalid'
  await assert.rejects(generator.generate({ modelId: 'failure', prompt: 'invalid', source: 'studio' }), error => {
    assert.equal(error.code, 'INVALID_IMAGE')
    return true
  })
  assert.equal(store.getState().gallery.length, 0)
})
