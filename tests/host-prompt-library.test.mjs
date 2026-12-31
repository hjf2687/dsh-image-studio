import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { syncPromptLibrary } from '../scripts/sync-prompt-library.mjs'

const host = await import(process.env.IMAGE_STUDIO_TEST_SOURCE === '1' ? '../src/host/index.ts' : '../lib/index.js')
const {
  Store,
  ImageGenerator,
  PromptLibrary,
  PROMPT_LIBRARY_MAX_PRESETS,
  PROMPT_LIBRARY_PRESET_NAME_MAX,
  PROMPT_LIBRARY_PRESET_TEXT_MAX,
  createHttpHandler,
  createTools,
  loadPromptLibrary,
  resolvePromptLibraryDirectory,
} = host

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// Counts from the checked-in snapshot; re-sync may legitimately change them and this
// expectation should then be updated together with the snapshot.
const SNAPSHOT = { entries: 3636, adultEntries: 257, categories: 26, presets: 2 }

async function temporaryRoot(t, prefix = 'image-studio-prompt-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function temporaryStore(t) {
  const store = new Store({ dataRoot: await temporaryRoot(t) })
  await store.init()
  return store
}

async function writeJson(directory, name, value) {
  await writeFile(path.join(directory, name), `${JSON.stringify(value, null, 2)}\n`)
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

async function presetCall(origin, method, body) {
  return request(origin, '/image-studio/api/prompt-library/presets', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

let cachedSnapshot
async function snapshotLibrary() {
  if (cachedSnapshot === undefined) cachedSnapshot = await loadPromptLibrary()
  return cachedSnapshot
}

test('bundled snapshot loads from the plugin package without ComfyUI', async t => {
  const directory = resolvePromptLibraryDirectory()
  assert(directory, 'the bundled prompt-library directory must resolve from the Host module')
  assert.match(directory, /prompt-library$/)
  assert(!directory.toLowerCase().includes('comfyui'), 'runtime loading must not point at the ComfyUI source directory')
  // The production bundle lives at <package>/lib/index.js; the resolver must walk up to
  // <package>/prompt-library from there as well as from src/host/prompt-library.ts.
  assert.equal(resolvePromptLibraryDirectory(new URL('../lib/index.js', import.meta.url).href), directory)

  const library = await loadPromptLibrary()
  t.diagnostic(`snapshot: ${library.entries.length} entries, ${library.categories.length} categories, ${library.presets.length} presets (${directory})`)
  assert.equal(library.entries.length, SNAPSHOT.entries)
  assert.equal(library.categories.length, SNAPSHOT.categories)
  assert.equal(library.presets.length, SNAPSHOT.presets)
  assert.deepEqual(library.warnings, [])

  // Category order comes from tags.json: normal categories first, negative ones together at the bottom.
  assert.deepEqual(library.categories.slice(0, 5).map(category => category.label), ['画质', '人物', '身体', '表情', '动作'])
  assert.deepEqual(library.categories.slice(-2).map(category => category.label), ['写实负面', '负面'])
  assert.deepEqual(library.categories.filter(category => category.negative).map(category => category.label), ['写实负面', '负面'])
  const counts = new Map(library.categories.map(category => [category.label, category.count]))
  assert.equal(counts.get('画质'), 52)
  assert.equal(counts.get('人物'), 235)
  assert.equal(counts.get('身体'), 249)
  assert.equal(counts.get('动作'), 256, '20_动作 owns the merged action list')
  assert.equal(counts.get('服饰'), 438)
  assert.equal(counts.get('人物名'), 436, '25_人物名 owns the expanded character list')
  assert.equal(library.categories.filter(category => category.adult).map(category => category.label).join(','), 'NSFW·身体,NSFW·行为,NSFW·特殊')
  assert.equal(library.entries.filter(entry => entry.adult).length, SNAPSHOT.adultEntries)

  // Field mapping and stable ids.
  const masterpiece = library.entries.find(entry => entry.tag === 'masterpiece' && entry.category === '画质')
  assert.deepEqual(
    { category: masterpiece.category, tag: masterpiece.tag, label: masterpiece.label, adult: masterpiece.adult, negative: masterpiece.negative },
    { category: '画质', tag: 'masterpiece', label: '大师之作', adult: false, negative: false },
  )
  assert.match(masterpiece.id, /^tag_[0-9a-f]{12}$/)
  assert.equal(new Set(library.entries.map(entry => entry.id)).size, library.entries.length, 'entry ids are unique')
  assert.equal(library.entries.filter(entry => entry.alias !== undefined).length > 0, true)
  assert.equal(library.entries.filter(entry => entry.description !== undefined).length > 0, true)
  assert(library.presets.every(preset => preset.text.length > 0 && /^preset_[0-9a-f]{12}$/.test(preset.id)))
  assert.deepEqual(library.presets.map(preset => preset.name), ['花野少女', '人物三视图'])
  assert.equal(library.presets.find(preset => preset.name === '人物三视图').text.includes('三视图'), true)

  // A second load produces the same ids, so selection state survives a Host restart.
  const reloaded = await loadPromptLibrary()
  assert.deepEqual(reloaded.entries.map(entry => entry.id), library.entries.map(entry => entry.id))
  assert.deepEqual(reloaded.presets.map(preset => preset.id), library.presets.map(preset => preset.id))

  // The manual drawer returns the complete local library, NSFW category included:
  // `adult` is only an advisory label and never filters entries or presets.
  const page = library.query({})
  t.diagnostic(`default page: total=${page.total}, entries=${page.entries.length}, limit=${page.limit}, categories=${page.categories.length}, presets=${page.presets.length}`)
  assert.deepEqual(Object.keys(page).sort(), ['categories', 'entries', 'limit', 'offset', 'presets', 'total', 'warnings'])
  assert.equal(page.total, SNAPSHOT.entries)
  assert.equal(page.entries.length, 60)
  assert.equal(page.limit, 60)
  assert.equal(page.offset, 0)
  assert.equal(page.categories.length, SNAPSHOT.categories)
  assert.equal(page.presets.length, SNAPSHOT.presets)
  assert.deepEqual(page.warnings, [])
  assert.equal(library.query({ category: 'NSFW·身体' }).total, 71, 'ordinary clothing and body traits moved out')
  assert(library.query({ category: 'NSFW·身体' }).entries.every(entry => entry.adult))
})

test('package ships the snapshot and the sync script', async () => {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))
  assert(manifest.files.includes('prompt-library/**'))
  assert(manifest.files.includes('scripts/**'))
  assert.equal(manifest.scripts['sync:prompt-library'], 'node scripts/sync-prompt-library.mjs')
  assert.equal(manifest.engines.node, '>=24')
  assert.match(manifest.packageManager, /^pnpm@\d+\.\d+\.\d+$/)
  assert.equal(manifest.scripts.prepack, 'pnpm run verify')
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '~4.1.0')
  assert.equal(manifest.devDependencies['@deepseek-ai/cordis'], '~4.1.0')
  assert.equal(manifest.peerDependencies.react, '>=19 <20')
  const directory = resolvePromptLibraryDirectory()
  for (const name of ['tags.json', '25_人物名.json', '80_NSFW.json', 'presets.json']) {
    await stat(path.join(directory, name))
  }
  // The snapshot ships JSON payloads only: no generated provenance document.
  await assert.rejects(stat(path.join(directory, 'SOURCE.md')), error => error.code === 'ENOENT')
})

test('parser merges { order, tags } and bare category files exactly like the source loader', async t => {
  const directory = await temporaryRoot(t)
  await writeJson(directory, 'tags.json', { note: 'baseline', order: ['A', 'B', 'C', '负面'], tags: {} })
  await writeJson(directory, '10_a.json', {
    order: ['A'],
    tags: {
      A: [
        { t: 'alpha', z: '甲' },
        { t: 'dup', z: '重复' },
        { t: '', z: '空' },
        { t: '   ', z: '空白' },
        { t: 'keep', z: '保留', z2: '别名', d: '说明', cat: '参数' },
      ],
    },
  })
  await writeJson(directory, '20_b.json', {
    order: ['B'],
    tags: { B: [{ t: 'beta', z: '乙' }], A: [{ t: 'dup', z: '重复2' }, { t: 'alpha2', z: '再来' }] },
  })
  // Bare format: no `order` and no `tags` wrapper.
  await writeJson(directory, '30_bare.json', { C: [{ t: 'gamma', z: '丙' }] })
  await writeJson(directory, '40_empty.json', { order: [], tags: { Empty: [] } })
  await writeJson(directory, '50_negative.json', { order: [], tags: { 负面: [{ t: 'bad', z: '坏' }], D: [{ t: 'delta', z: '丁' }] } })
  await writeJson(directory, 'presets.json', { 预设A: '一段完整预设文本' })
  // Backup/temp files start with `_`/`.` and must never be parsed.
  await writeFile(path.join(directory, '_backup.json'), '{broken')
  await writeFile(path.join(directory, '.hidden.json'), '{broken')

  const library = await loadPromptLibrary({ directory })
  assert.deepEqual(library.warnings, [])
  assert.deepEqual(library.categories.map(category => category.label), ['A', 'B', 'C', 'D', '负面'])
  assert.deepEqual(library.entries.filter(entry => entry.category === 'A').map(entry => entry.tag), ['alpha', 'dup', 'keep', 'alpha2'])
  assert.deepEqual(library.entries.filter(entry => entry.category === 'D').map(entry => entry.tag), ['delta'])
  assert.equal(library.categories.at(-1).label, '负面')
  assert.equal(library.categories.at(-1).negative, true)
  assert(library.entries.every(entry => entry.adult === false))

  const keep = library.entries.find(entry => entry.tag === 'keep')
  assert.deepEqual(
    { label: keep.label, alias: keep.alias, description: keep.description, lineCategory: keep.lineCategory, negative: keep.negative },
    { label: '保留', alias: '别名', description: '说明', lineCategory: '参数', negative: false },
  )
  assert.equal(library.entries.find(entry => entry.tag === 'dup').label, '重复', 'the first duplicate wins')
  assert.equal(library.entries.some(entry => entry.category === 'Empty'), false)
  assert.equal(library.presets.length, 1)
  assert.equal(library.presets[0].name, '预设A')
  assert.equal(library.query({ category: 'A' }).total, 4)
  assert.equal(library.query({ category: library.categories.find(category => category.label === 'A').id }).total, 4)
  assert.equal(library.query({ category: 'missing' }).total, 0)
  const reloaded = await loadPromptLibrary({ directory })
  assert.deepEqual(reloaded.entries.map(entry => entry.id), library.entries.map(entry => entry.id))
})

test('one broken file or preset file becomes a warning instead of taking the library down', async t => {
  const directory = await temporaryRoot(t)
  await writeJson(directory, 'tags.json', { order: ['A'], tags: {} })
  await writeJson(directory, '10_good.json', { order: ['A'], tags: { A: [{ t: 'alpha', z: '甲' }] } })
  await writeFile(path.join(directory, '20_bad.json'), '{ this is not json')
  await writeFile(path.join(directory, '30_wrong-root.json'), '[]')
  await writeFile(path.join(directory, '40_wrong-tags.json'), '{"tags": []}')
  await writeJson(directory, '50_bare.json', { Z: [{ t: 'zeta', z: '泽塔' }] })
  await writeFile(path.join(directory, 'presets.json'), '{broken presets')

  const library = await loadPromptLibrary({ directory })
  assert.deepEqual(library.categories.map(category => category.label), ['A', 'Z'])
  assert.deepEqual(library.entries.map(entry => entry.tag), ['alpha', 'zeta'])
  assert.equal(library.presets.length, 0)
  assert(library.warnings.some(warning => warning.includes('20_bad.json')), 'invalid JSON is reported')
  assert(library.warnings.some(warning => warning.includes('30_wrong-root.json')), 'non-object root is reported')
  assert(library.warnings.some(warning => warning.includes('40_wrong-tags.json')), 'invalid tags field is reported')
  assert(library.warnings.some(warning => warning.includes('presets.json')), 'broken presets are reported')

  const missing = await loadPromptLibrary({ directory: path.join(directory, 'does-not-exist') })
  assert.equal(missing.entries.length, 0)
  assert.match(missing.warnings[0], /could not be read/)
  const empty = await temporaryRoot(t)
  const noFiles = await loadPromptLibrary({ directory: empty })
  assert.match(noFiles.warnings[0], /contains no library JSON files/)
})

test('query filters category/search/pagination and always returns every entry and preset', () => {
  const categories = [
    { id: 'cat_quality', label: '画质', count: 1, adult: false, negative: false },
    { id: 'cat_nsfw', label: 'NSFW·身体', count: 1, adult: true, negative: false },
    { id: 'cat_negative', label: '负面', count: 1, adult: false, negative: true },
    { id: 'cat_scene', label: '场景', count: 1, adult: false, negative: false },
  ]
  const library = new PromptLibrary({
    entries: [
      { id: 'e1', category: '画质', tag: 'masterpiece', label: '大师之作', alias: '杰作', description: '提升画质', adult: false, negative: false },
      { id: 'e2', category: 'NSFW·身体', tag: 'nude', label: '裸体', adult: true, negative: false },
      { id: 'e3', category: '负面', tag: 'bad hands', label: '坏手', adult: false, negative: true, lineCategory: '负面参数' },
      { id: 'e4', category: '场景', tag: 'sunset', label: '夕阳', alias: '落日', description: 'golden hour light', adult: false, negative: false },
    ],
    categories,
    presets: [
      { id: 'p1', name: '流萤送花', text: 'firefly flower field' },
      { id: 'p2', name: '城市夜景', text: 'city night street' },
    ],
    warnings: ['snapshot warning'],
  })

  // No NSFW filtering: the drawer returns the user's full local library.
  const defaults = library.query({})
  assert.equal(defaults.total, 4)
  assert(defaults.entries.some(entry => entry.adult))
  assert.equal(library.query({ category: 'NSFW·身体' }).total, 1)
  assert.deepEqual(library.query({ category: 'NSFW·身体' }).entries.map(entry => entry.id), ['e2'])

  assert.deepEqual(library.query({ query: '杰作' }).entries.map(entry => entry.id), ['e1'])
  assert.deepEqual(library.query({ query: '提升' }).entries.map(entry => entry.id), ['e1'])
  assert.deepEqual(library.query({ query: '场景' }).entries.map(entry => entry.id), ['e4'])
  assert.deepEqual(library.query({ query: 'BAD' }).entries.map(entry => entry.id), ['e3'])
  assert.deepEqual(library.query({ query: 'masterpiece 大师' }).entries.map(entry => entry.id), ['e1'])
  assert.equal(library.query({ query: 'unmatched' }).total, 0)
  assert.equal(library.query({ query: 'unmatched' }).presets.length, 0)

  assert.deepEqual(library.query({ category: '画质' }).entries.map(entry => entry.id), ['e1'])
  assert.deepEqual(library.query({ category: 'cat_quality' }).entries.map(entry => entry.id), ['e1'])
  assert.equal(library.query({ category: 'missing' }).total, 0)

  const paged = library.query({ limit: 2, offset: 1 })
  assert.equal(paged.total, 4)
  assert.deepEqual(paged.entries.map(entry => entry.id), ['e2', 'e3'])
  assert.equal(paged.limit, 2)
  assert.equal(paged.offset, 1)
  assert.equal(library.query({ limit: 1000 }).limit, 100)
  assert.equal(library.query({ limit: 0 }).limit, 1)
  assert.equal(library.query({ limit: Number.NaN }).limit, 60)
  assert.equal(library.query({ offset: -5 }).offset, 0)

  assert.deepEqual(library.query({ query: 'firefly' }).presets.map(preset => preset.name), ['流萤送花'])
  assert.deepEqual(library.query({ query: '流萤' }).presets.map(preset => preset.name), ['流萤送花'])
  assert.deepEqual(library.query({ query: 'CITY' }).presets.map(preset => preset.name), ['城市夜景'])
  assert.equal(library.query({}).presets.length, 2)
  assert.equal(library.query({}).warnings[0], 'snapshot warning')
  const returned = library.query({})
  returned.warnings.push('mutated')
  assert.deepEqual(library.query({}).warnings, ['snapshot warning'])
})

test('HTTP GET /api/prompt-library returns the full manual library with category, query and pagination contracts', async t => {
  const library = await snapshotLibrary()
  const store = await temporaryStore(t)
  const generator = new ImageGenerator(store)
  const auth = { requestRejection: () => undefined }
  const origin = await listen(t, createHttpHandler(store, generator, auth, library))

  const page = await request(origin, '/image-studio/api/prompt-library')
  assert.equal(page.status, 200)
  assert.equal(page.body.ok, true)
  assert.deepEqual(Object.keys(page.body.data).sort(), ['categories', 'entries', 'limit', 'offset', 'presets', 'total', 'warnings'])
  assert.equal(page.body.data.total, SNAPSHOT.entries)
  assert.equal(page.body.data.entries.length, 60)
  assert.equal(page.body.data.limit, 60)
  assert.equal(page.body.data.offset, 0)
  assert.equal(page.body.data.categories.length, SNAPSHOT.categories)
  assert.equal(page.body.data.presets.length, SNAPSHOT.presets)
  assert.deepEqual(page.body.data.warnings, [])

  // NSFW categories are ordinary categories now.
  const nsfw = await request(origin, '/image-studio/api/prompt-library?category=NSFW%C2%B7%E8%BA%AB%E4%BD%93')
  assert.equal(nsfw.body.data.total, 71)
  assert(nsfw.body.data.entries.every(entry => entry.adult === true && entry.category === 'NSFW·身体'))

  const search = await request(origin, `/image-studio/api/prompt-library?query=${encodeURIComponent('初音未来')}&limit=5`)
  assert.equal(search.status, 200)
  assert(search.body.data.total >= 1)
  assert(search.body.data.entries.some(entry => entry.label.includes('初音未来')))

  const quality = library.categories.find(category => category.label === '画质')
  const byLabel = await request(origin, '/image-studio/api/prompt-library?category=%E7%94%BB%E8%B4%A8')
  assert.equal(byLabel.body.data.total, 52)
  const byId = await request(origin, `/image-studio/api/prompt-library?category=${quality.id}`)
  assert.equal(byId.body.data.total, 52)
  assert(byId.body.data.entries.every(entry => entry.category === '画质'))

  const tailOffset = SNAPSHOT.entries - 60
  const rest = await request(origin, `/image-studio/api/prompt-library?offset=${tailOffset}&limit=60`)
  assert.equal(rest.body.data.total, SNAPSHOT.entries)
  assert.equal(rest.body.data.entries.length, 60)
  assert.equal(rest.body.data.limit, 60)

  for (const invalid of ['limit=0', 'limit=101', 'offset=-1', `query=${'x'.repeat(1001)}`]) {
    const response = await request(origin, `/image-studio/api/prompt-library?${invalid}`)
    assert.equal(response.status, 400, invalid)
    assert.equal(response.body.error.code, 'INVALID_INPUT', invalid)
  }

  // Old three-argument createHttpHandler calls stay valid; without a fourth argument the
  // endpoint returns an explicit empty page instead of breaking existing tests.
  const legacyOrigin = await listen(t, createHttpHandler(store, generator, auth))
  const legacy = await request(legacyOrigin, '/image-studio/api/prompt-library')
  assert.equal(legacy.status, 200)
  assert.equal(legacy.body.data.total, 0)
  assert.deepEqual(legacy.body.data.entries, [])
  assert.equal(legacy.body.data.warnings.length, 1)

  // No Connection still fails closed for every HTTP route.
  const noAuthOrigin = await listen(t, createHttpHandler(store, generator, undefined, library))
  const noAuth = await request(noAuthOrigin, '/image-studio/api/prompt-library')
  assert.equal(noAuth.status, 503)
  assert.equal(noAuth.body.error.code, 'HTTP_AUTH_UNAVAILABLE')
})

test('personal presets start from the bundled baseline and persist add/overwrite/delete in the user file', async t => {
  const root = await temporaryRoot(t, 'image-studio-presets-')
  const presetsFile = path.join(root, 'profile', 'prompt-presets.json')
  const baselineFile = path.join(resolvePromptLibraryDirectory(), 'presets.json')
  const baseline = JSON.parse(await readFile(baselineFile, 'utf8'))
  assert.equal(Object.keys(baseline).length, SNAPSHOT.presets)

  // No user file yet: the packaged snapshot is the initial baseline.
  const library = await loadPromptLibrary({ presetsFile })
  assert.equal(library.presetsFile, presetsFile)
  assert.equal(library.presets.length, SNAPSHOT.presets)
  assert.deepEqual(library.warnings, [])

  const saved = await library.savePreset('  我的新预设  ', '  a complete custom prompt  ')
  assert.deepEqual(saved, { id: saved.id, name: '我的新预设', text: 'a complete custom prompt' })
  assert.match(saved.id, /^preset_[0-9a-f]{12}$/)
  assert.equal(library.presets.length, SNAPSHOT.presets + 1)
  assert.equal(library.presets.at(-1).name, '我的新预设')
  assert.equal(library.query({}).presets.length, SNAPSHOT.presets + 1)
  // The on-disk format stays `{ name: text }` and includes the baseline so a later
  // deletion of a bundled preset is not resurrected by the next startup.
  assert.deepEqual(JSON.parse(await readFile(presetsFile, 'utf8')), { ...baseline, '我的新预设': 'a complete custom prompt' })
  assert.deepEqual((await readdir(path.dirname(presetsFile))).filter(name => name.endsWith('.tmp')), [])
  if (process.platform !== 'win32') assert.equal((await stat(presetsFile)).mode & 0o777, 0o600)

  // Same trimmed name is an upsert: stable id, no duplicate, new text.
  const overwritten = await library.savePreset('我的新预设', 'updated text')
  assert.equal(overwritten.id, saved.id)
  assert.equal(library.presets.length, SNAPSHOT.presets + 1)
  assert.equal(library.presets.find(preset => preset.name === '我的新预设').text, 'updated text')

  // A restart reads the user file instead of falling back to the snapshot baseline.
  const reloaded = await loadPromptLibrary({ presetsFile })
  assert.equal(reloaded.presets.length, SNAPSHOT.presets + 1)
  assert.equal(reloaded.presets.find(preset => preset.name === '我的新预设').text, 'updated text')
  assert.deepEqual(reloaded.warnings, [])

  assert.equal(await reloaded.deletePreset('  我的新预设 '), true)
  assert.equal(reloaded.presets.length, SNAPSHOT.presets)
  assert.equal(JSON.parse(await readFile(presetsFile, 'utf8'))['我的新预设'], undefined)
  assert.equal(await reloaded.deletePreset('我的新预设'), false)
  assert.equal(await reloaded.deletePreset('不存在的预设'), false)

  // Deleting a baseline preset persists as well.
  assert.equal(await reloaded.deletePreset(library.presets[0].name), true)
  const afterDelete = await loadPromptLibrary({ presetsFile })
  assert.equal(afterDelete.presets.length, SNAPSHOT.presets - 1)
  assert.equal(afterDelete.presets.some(preset => preset.name === library.presets[0].name), false)
})

test('user preset saves are serialized, validated, and limited to a hundred entries', async t => {
  const root = await temporaryRoot(t, 'image-studio-presets-queue-')
  const presetsFile = path.join(root, 'prompt-presets.json')
  const library = await loadPromptLibrary({ presetsFile })
  assert.equal(library.presets.length, SNAPSHOT.presets)

  // Concurrent saves all land; the file is rewritten once per queued operation and
  // the final file exactly matches the in-memory order.
  await Promise.all(Array.from({ length: 10 }, (_value, index) => library.savePreset(`并发 ${index}`, `text ${index}`)))
  assert.equal(library.presets.length, SNAPSHOT.presets + 10)
  assert.deepEqual(library.presets.slice(SNAPSHOT.presets).map(preset => preset.name), Array.from({ length: 10 }, (_value, index) => `并发 ${index}`))
  const persisted = JSON.parse(await readFile(presetsFile, 'utf8'))
  assert.equal(Object.keys(persisted).length, SNAPSHOT.presets + 10)
  assert.equal(persisted['并发 3'], 'text 3')
  assert.equal((await loadPromptLibrary({ presetsFile })).presets.length, SNAPSHOT.presets + 10)

  // Interleaved deletes and saves stay consistent.
  await Promise.all([
    ...Array.from({ length: 5 }, (_value, index) => library.deletePreset(`并发 ${index}`)),
    ...Array.from({ length: 5 }, (_value, index) => library.savePreset(`新增 ${index}`, `new ${index}`)),
  ])
  assert.equal(library.presets.length, SNAPSHOT.presets + 10)
  const mixed = JSON.parse(await readFile(presetsFile, 'utf8'))
  assert.deepEqual(Object.keys(mixed), library.presets.map(preset => preset.name))

  // Invalid input is rejected without touching the file and cannot poison the queue.
  const before = await readFile(presetsFile, 'utf8')
  const invalid = [
    ['', 'ok'], ['   ', 'ok'], ['x'.repeat(PROMPT_LIBRARY_PRESET_NAME_MAX + 1), 'ok'],
    ['ok', ''], ['ok', '   '], ['ok', 'x'.repeat(PROMPT_LIBRARY_PRESET_TEXT_MAX + 1)],
    [123, 'ok'], ['ok', 456],
  ]
  for (const [name, text] of invalid) {
    await assert.rejects(library.savePreset(name, text), error => {
      assert.equal(error.code, 'INVALID_INPUT')
      assert.equal(error.status, 400)
      return true
    })
  }
  await assert.rejects(library.deletePreset(''), error => error.code === 'INVALID_INPUT')
  await assert.rejects(library.deletePreset(undefined), error => error.code === 'INVALID_INPUT')
  assert.equal(await readFile(presetsFile, 'utf8'), before, 'rejected input must not rewrite the user file')
  const boundary = await library.savePreset('x'.repeat(PROMPT_LIBRARY_PRESET_NAME_MAX), '  boundary text  ')
  assert.equal(boundary.name, 'x'.repeat(PROMPT_LIBRARY_PRESET_NAME_MAX))
  assert.equal(boundary.text, 'boundary text')
  assert.equal(boundary.text.length <= PROMPT_LIBRARY_PRESET_TEXT_MAX, true)

  // The 100-entry ceiling rejects a new name but still lets an existing one update.
  const fullFile = path.join(root, 'full', 'prompt-presets.json')
  const full = new PromptLibrary({
    entries: [],
    categories: [],
    presets: Array.from({ length: PROMPT_LIBRARY_MAX_PRESETS }, (_value, index) => ({ id: `stable-${index}`, name: `预设${index}`, text: 'text' })),
    warnings: [],
    presetsFile: fullFile,
  })
  await assert.rejects(full.savePreset('再来一个', 'text'), error => {
    assert.equal(error.code, 'PROMPT_PRESET_LIMIT_EXCEEDED')
    return true
  })
  assert.equal(full.presets.length, PROMPT_LIBRARY_MAX_PRESETS)
  const updated = await full.savePreset('预设0', 'updated')
  assert.equal(updated.id, 'stable-0', 'an upsert keeps the existing stable id')
  assert.equal(full.presets[0].text, 'updated')
  assert.equal(Object.keys(JSON.parse(await readFile(fullFile, 'utf8'))).length, PROMPT_LIBRARY_MAX_PRESETS)
})

test('a library without a preset file, or with a corrupt user file, degrades safely', async t => {
  const readOnly = new PromptLibrary({ entries: [], categories: [], presets: [], warnings: [] })
  assert.equal(readOnly.presetsFile, undefined)
  await assert.rejects(readOnly.savePreset('预设', 'text'), error => {
    assert.equal(error.code, 'PROMPT_PRESETS_UNAVAILABLE')
    assert.equal(error.status, 409)
    return true
  })
  await assert.rejects(readOnly.deletePreset('预设'), error => error.code === 'PROMPT_PRESETS_UNAVAILABLE')

  const root = await temporaryRoot(t, 'image-studio-presets-broken-')
  const presetsFile = path.join(root, 'prompt-presets.json')
  await writeFile(presetsFile, '{broken')
  const broken = await loadPromptLibrary({ presetsFile })
  assert.equal(broken.presets.length, 0)
  assert(broken.warnings.some(warning => warning.includes('prompt-presets.json')), 'a corrupt user preset file is reported')
})

test('HTTP POST/DELETE /api/prompt-library/presets edits and persists personal presets', async t => {
  const dataRoot = await temporaryRoot(t, 'image-studio-presets-http-')
  const store = new Store({ dataRoot })
  await store.init()
  const presetsFile = path.join(dataRoot, 'prompt-presets.json')
  const library = await loadPromptLibrary({ presetsFile })
  const generator = new ImageGenerator(store)
  const auth = { requestRejection: () => undefined }
  const origin = await listen(t, createHttpHandler(store, generator, auth, library))

  // The GET endpoint exposes the baseline before any edit.
  const initial = await request(origin, '/image-studio/api/prompt-library')
  assert.equal(initial.body.data.presets.length, SNAPSHOT.presets)

  const created = await presetCall(origin, 'POST', { name: '  HTTP 预设  ', text: '  http preset text  ' })
  assert.equal(created.status, 201)
  assert.equal(created.body.ok, true)
  assert.equal(created.body.data.presets.length, SNAPSHOT.presets + 1)
  assert.deepEqual(created.body.data.presets.at(-1), {
    id: created.body.data.presets.at(-1).id,
    name: 'HTTP 预设',
    text: 'http preset text',
  })
  assert.equal(JSON.parse(await readFile(presetsFile, 'utf8'))['HTTP 预设'], 'http preset text')

  const overwritten = await presetCall(origin, 'POST', { name: 'HTTP 预设', text: 'second text' })
  assert.equal(overwritten.body.data.presets.length, SNAPSHOT.presets + 1)
  assert.equal(overwritten.body.data.presets.at(-1).text, 'second text')
  assert.equal(overwritten.body.data.presets.at(-1).id, created.body.data.presets.at(-1).id)

  const deleted = await presetCall(origin, 'DELETE', { name: 'HTTP 预设' })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body.data.presets.length, SNAPSHOT.presets)
  assert.equal(JSON.parse(await readFile(presetsFile, 'utf8'))['HTTP 预设'], undefined)

  const missingName = await presetCall(origin, 'DELETE', { name: '不存在的预设' })
  assert.equal(missingName.status, 404)
  assert.equal(missingName.body.error.code, 'PRESET_NOT_FOUND')

  for (const body of [{}, { name: '' , text: 'text' }, { name: 'ok' }, { name: 'ok', text: '' },
    { name: 'x'.repeat(PROMPT_LIBRARY_PRESET_NAME_MAX + 1), text: 'text' },
    { name: 'ok', text: 'x'.repeat(PROMPT_LIBRARY_PRESET_TEXT_MAX + 1) }]) {
    const response = await presetCall(origin, 'POST', body)
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 80))
    assert.equal(response.body.error.code, 'INVALID_INPUT')
  }
  const methodNotAllowed = await request(origin, '/image-studio/api/prompt-library/presets')
  assert.equal(methodNotAllowed.status, 405)
  assert.equal(methodNotAllowed.body.error.code, 'METHOD_NOT_ALLOWED')

  // No Connection still fails closed; a handler built without a library keeps its
  // read-only empty library and refuses edits explicitly instead of crashing.
  const noAuthOrigin = await listen(t, createHttpHandler(store, generator, undefined, library))
  const noAuth = await presetCall(noAuthOrigin, 'POST', { name: 'x', text: 'y' })
  assert.equal(noAuth.status, 503)
  const legacyOrigin = await listen(t, createHttpHandler(store, generator, auth))
  const legacy = await presetCall(legacyOrigin, 'POST', { name: 'x', text: 'y' })
  assert.equal(legacy.status, 409)
  assert.equal(legacy.body.error.code, 'PROMPT_PRESETS_UNAVAILABLE')
})

test('the manual library has no AI tool: four tools stay and generate never references it', async t => {
  const store = await temporaryStore(t)
  const generator = new ImageGenerator(store)
  const tools = createTools(store, generator)
  assert.equal(tools.length, 4)
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'image_studio_catalog',
    'image_studio_gallery',
    'image_studio_generate',
    'image_studio_session_images',
  ])
  assert.equal(tools.some(tool => tool.name.includes('prompt_library')), false)

  const generate = tools.find(tool => tool.name === 'image_studio_generate')
  assert.doesNotMatch(generate.description, /image_studio_prompt_library|prompt library/i)
  assert.match(generate.description, /image_studio_catalog/)
})

test('sync script copies only JSON payloads and keeps presets separate', async t => {
  const root = await temporaryRoot(t, 'image-studio-sync-')
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  await mkdir(source)
  await writeJson(source, 'tags.json', { order: ['A'], tags: {} })
  await writeJson(source, '10_a.json', { order: ['A'], tags: { A: [{ t: 'alpha', z: '甲' }] } })
  await writeJson(source, '_presets.json', { 预设A: 'text' })
  await writeFile(path.join(source, '_backup.json'), '{broken')
  await writeFile(path.join(source, '.hidden.json'), '{broken')
  await writeFile(path.join(source, 'notes.txt'), 'not copied')
  const sourceBefore = (await readdir(source)).sort()

  const summary = await syncPromptLibrary({ source, target, dryRun: false, quiet: true })
  assert.equal(summary.dryRun, false)
  assert.deepEqual(summary.copied.sort(), ['10_a.json', 'tags.json'])
  assert.equal(summary.presets, 'presets.json')
  assert.deepEqual(summary.removedStale, [])
  const targetFiles = (await readdir(target)).sort()
  assert.deepEqual(targetFiles, ['10_a.json', 'presets.json', 'tags.json'].sort())
  assert.deepEqual(await readFile(path.join(target, 'tags.json')), await readFile(path.join(source, 'tags.json')))
  assert.deepEqual(await readFile(path.join(target, 'presets.json')), await readFile(path.join(source, '_presets.json')))
  assert.deepEqual((await readdir(source)).sort(), sourceBefore, 'the source directory must stay untouched')

  // A source deletion removes the stale snapshot file; a legacy SOURCE.md from an
  // older sync is deleted instead of being regenerated.
  await unlink(path.join(source, '10_a.json'))
  await writeJson(source, '20_b.json', { order: [], tags: { B: [{ t: 'beta', z: '乙' }] } })
  await writeFile(path.join(target, 'SOURCE.md'), '# stale provenance\n')
  const second = await syncPromptLibrary({ source, target, dryRun: false, quiet: true })
  assert.deepEqual(second.removedStale, ['10_a.json'])
  const after = (await readdir(target)).sort()
  assert.deepEqual(after, ['20_b.json', 'presets.json', 'tags.json'].sort())

  // Dry-run reads and reports but writes nothing.
  const dryTarget = path.join(root, 'dry-target')
  const dry = await syncPromptLibrary({ source, target: dryTarget, dryRun: true, quiet: true })
  assert.equal(dry.dryRun, true)
  assert.deepEqual(dry.removedStale, [])
  await assert.rejects(stat(dryTarget), error => error.code === 'ENOENT')

  await assert.rejects(syncPromptLibrary({ source: path.join(root, 'missing'), target, quiet: true }), /not a readable directory/)
  const emptySource = path.join(root, 'empty-source')
  await mkdir(emptySource)
  await assert.rejects(syncPromptLibrary({ source: emptySource, target, dryRun: false, quiet: true }), /Refusing incomplete source/)
})