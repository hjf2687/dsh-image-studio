import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../', import.meta.url)
const source = path => readFileSync(new URL(path, root), 'utf8')

/**
 * Explanatory comments are allowed to *mention* the rejected mechanisms (they
 * document why it was not done), so contract assertions run on code only.
 */
function code(path) {
  return source(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

test('the initial App state never downloads the full gallery index', () => {
  const api = source('src/client/api.ts')
  const app = source('src/client/App.tsx')
  // GET /state?galleryLimit=0 answers gallery:[] + galleryTotal.
  assert.match(api, /\/state\?galleryLimit=0/)
  assert.match(app, /fetchState\(\)/)
  assert.doesNotMatch(app, /api<[^>]*>\('\/state'\)/)
  // The tab badge reads the server-side total, not state.gallery.length.
  assert.match(app, /galleryTotalOf\(state\)/)
  assert.doesNotMatch(app, /state\?\.gallery\.length/)
})

test('gallery and the create picker both page through /gallery', () => {
  const api = source('src/client/api.ts')
  const gallery = source('src/client/GalleryPage.tsx')
  const create = source('src/client/CreatePage.tsx')
  assert.match(api, /export async function fetchGalleryPage/)
  assert.match(gallery, /fetchGalleryPage\(/)
  assert.match(create, /fetchGalleryPage\(/)
  // Neither page may filter a full in-memory gallery any more.
  assert.doesNotMatch(gallery, /state\.gallery\.map/)
  assert.doesNotMatch(gallery, /state\.gallery\.length/)
  assert.doesNotMatch(create, /state\.gallery\.map/)
  assert.doesNotMatch(create, /state\.gallery\.length/)
  // Model filtering must send the real model id, not the display name.
  assert.match(gallery, /modelId/)
  assert.match(create, /modelId: sameModel \? draft\.modelId : undefined/)
})

test('stale responses are discarded with a request sequence, never an AbortController', () => {
  for (const file of ['src/client/App.tsx', 'src/client/GalleryPage.tsx', 'src/client/CreatePage.tsx']) {
    const text = code(file)
    assert.match(text, /createSequenceGuard/, `${file} must use the reload sequence`)
    assert.doesNotMatch(text, /AbortController|\.abort\(|signal:/, `${file} must not cancel requests`)
  }
  const query = code('src/client/gallery-query.ts')
  assert.match(query, /isLatest\(token/)
})

test('no manual generation cancel mechanism was added', () => {
  for (const file of ['src/client/App.tsx', 'src/client/CreatePage.tsx', 'src/client/GalleryPage.tsx', 'src/client/create-upload.ts', 'src/client/create-reuse.ts']) {
    const text = code(file)
    assert.doesNotMatch(text, /AbortController|signal:|取消生成|停止生成|onCancel/, `${file} must not cancel generation`)
  }
  // There is no cancel button in the generate block either.
  assert.doesNotMatch(code('src/client/CreatePage.tsx'), /取消|停止/)
})

test('uploads block generation and model switching until the read finishes', () => {
  const create = source('src/client/CreatePage.tsx')
  // A FileReader in flight would otherwise append a stale file to a new draft.
  assert.match(create, /uploading > 0/)
  assert.match(create, /disabled=\{uploading > 0\}/)
  // The epoch is owned by App and shared down, because a gallery reuse rewrites
  // the draft from outside this page.
  assert.match(create, /draftEpoch: DraftEpoch/)
  assert.match(create, /const epoch = draftEpoch/)
  // Preview blob URLs are revoked when their reference leaves the draft.
  assert.match(create, /releaseDroppedReferences/)
  assert.match(source('src/client/App.tsx'), /releaseDroppedReferences/)
})

test('the upload gate is synchronous, not render-latency-bound', () => {
  const create = code('src/client/CreatePage.tsx')
  // `setUploading` alone only updates on the next render, so a Ctrl+Enter in the
  // same tick could read a stale count and post a request without the reference.
  assert.match(create, /createUploadTracker/)
  assert.match(create, /uploads\.begin\(\)/)
  assert.match(create, /uploads\.end\(\)/)
  // Both guards must ask the synchronous tracker, never a render-derived ref.
  assert.match(create, /if \(uploads\.busy\(\)\) \{ setError/)
  assert.match(create, /if \(uploads\.busy\(\)\) return/)
  assert.doesNotMatch(create, /uploadingRef/)
  // `end()` runs from `finally`, so a failed read cannot leave the gate closed.
  assert.match(create, /finally \{[\s\S]{0,200}uploads\.end\(\)/)
})

test('a reuse intent and a non-manual model change invalidate the upload epoch', () => {
  const create = code('src/client/CreatePage.tsx')
  const app = code('src/client/App.tsx')
  // Replaying from the gallery rewrites the draft; a FileReader started under the
  // old draft must not append to it. The bump happens in App's reuse click, not in
  // a later effect, so there is no window where a read can still land.
  assert.match(app, /draftEpoch\.bump\(\)/)
  assert.match(app, /const draftEpoch = useRef\(createDraftEpoch\(\)\)\.current/)
  assert.match(app, /draftEpoch=\{draftEpoch\}/)
  // CreatePage shares that epoch rather than owning a private one.
  assert.match(create, /const epoch = draftEpoch/)
  assert.doesNotMatch(create, /useRef\(createDraftEpoch\(\)\)/)
  // Bumps: App reuse, the reuse effect fallback, the auto model sync, the manual switch.
  assert.ok((app.match(/draftEpoch\.bump\(\)/g) ?? []).length >= 1)
  assert.ok((create.match(/epoch\.bump\(\)/g) ?? []).length >= 3)
  // The reuse effect must bump before it only re-focuses the prompt.
  assert.match(create, /if \(!reuseIntent \|\| reuseIntent\.nonce === appliedIntent\.current\) return[\s\S]{0,300}epoch\.bump\(\)/)
  // The auto-sync effect bumps too (a disabled model silently changed the draft).
  assert.match(create, /if \(!model \|\| draft\.modelId === model\.id\) return[\s\S]{0,160}epoch\.bump\(\)/)
})

test('a hidden dialog never intercepts global keys', () => {
  const dialog = source('src/client/gallery-dialog.ts')
  const focus = source('src/client/gallery-dialog-focus.ts')
  const app = source('src/client/App.tsx')
  const gallery = source('src/client/GalleryPage.tsx')
  const create = source('src/client/CreatePage.tsx')
  // All three pages stay mounted, so the window listener outlives the tab.
  assert.match(dialog, /export function isTrapVisible/)
  assert.match(dialog, /getClientRects/)
  assert.match(dialog, /if \(!trapAllowsKey\(options\.host, options\.visible\)\) return false/)
  // The hook must re-measure at event time and skip the initial focus while hidden.
  assert.match(focus, /isTrapVisible\(containerRef\.current\)/)
  assert.match(focus, /visible: visibleRef\.current && isTrapVisible/)
  assert.match(focus, /if \(visibleRef\.current && isTrapVisible\(host\)\)/)
  // Both dialogs are told which tab they live in.
  assert.match(app, /active=\{tab === 'create'\}/)
  assert.match(gallery, /active: boolean/)
  assert.match(gallery, /visible=\{active\}/)
  assert.match(create, /visible: active/)
  assert.match(create, /active=\{active\}/)
})

test('reference reuse validates capability, capacity and foreign parameters', () => {
  const reuse = source('src/client/create-reuse.ts')
  const app = source('src/client/App.tsx')
  const create = source('src/client/CreatePage.tsx')
  assert.match(reuse, /export function planReuse/)
  assert.match(reuse, /supportsReferences/)
  assert.match(reuse, /filterParamsForModel/)
  assert.match(app, /planReuse\(\{/)
  assert.match(create, /validateReferenceDraft/)
  assert.match(create, /supportsReferences\(model\)/)
})

test('dialogs trap and restore focus', () => {
  const detail = source('src/client/GalleryPage.tsx')
  const picker = source('src/client/CreatePage.tsx')
  for (const text of [detail, picker]) {
    assert.match(text, /useDialogFocus\(/)
    assert.match(text, /aria-modal="true"/)
    assert.match(text, /role="dialog"/)
    assert.match(text, /data-autofocus/)
  }
  const dialog = source('src/client/gallery-dialog.ts')
  assert.match(dialog, /createFocusRestorer|restore\(\)/)
  assert.match(dialog, /Escape/)
})

test('the stylesheet still parses as a template literal', async () => {
  // A backtick inside the String.raw comment used to end the template early and
  // broke the whole client bundle.
  const { styles } = await import('../src/client/styles.ts')
  assert.equal(typeof styles, 'string')
  assert.ok(styles.length > 20000)
  assert.ok(styles.includes('.ims-detail{'))
  assert.ok(styles.trimEnd().endsWith('}'))
  assert.doesNotMatch(styles, /\$\{/, 'no interpolation may remain in the static stylesheet')
  assert.doesNotMatch(source('src/client/styles.ts'), /String\.raw`[^`]*`[^`]*`/s)
})
