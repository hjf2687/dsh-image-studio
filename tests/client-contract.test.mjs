import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const root = new URL('../', import.meta.url)
const source = (path) => readFileSync(new URL(path, root), 'utf8')

test('client registers matching sidebar and main panel ids', () => {
  const entry = source('src/client/index.tsx')
  assert.match(entry, /id: 'image-studio'/)
  assert.match(entry, /key: 'image-studio'/)
  assert.match(entry, /key: 'image_studio_generate'/)
  assert.match(entry, /'tool\.call\.toolview'/)
})

test('secrets are write-only in provider editor', () => {
  const editor = source('src/client/SettingsEditors.tsx')
  assert.doesNotMatch(editor, /value=\{draft\.headers\}/)
  assert.match(editor, /if \(draft\.apiKey\) payload\.apiKey = draft\.apiKey/)
  assert.match(editor, /type="password"/)
})

test('all creation sources use the same host generation endpoint', () => {
  const create = source('src/client/CreatePage.tsx')
  assert.match(create, /source: 'studio'/)
  assert.match(create, /api<GenerationResult>\('\/generate'/)
  const hostGenerator = source('src/host/generator.ts')
  assert.match(hostGenerator, /this\.store\.saveImages\(/)
})

test('creation state survives tab switches instead of resetting', () => {
  const app = source('src/client/App.tsx')
  const create = source('src/client/CreatePage.tsx')
  // The three pages stay mounted; conditionally rendering them unmounted CreatePage and threw
  // away an in-flight generation, its results, and its error while the Host kept working.
  assert.doesNotMatch(app, /\{tab === 'create' && <CreatePage/)
  assert.match(app, /ims-tab-panel[^>]*hidden=\{tab !== 'create'\}/)
  assert.match(app, /hidden=\{tab !== 'gallery'\}/)
  assert.match(app, /hidden=\{tab !== 'settings'\}/)
  // Generation state is owned by App, not by the page that can be hidden.
  assert.match(app, /const \[session, setSession\] = useState<CreateSession>/)
  assert.match(create, /const \{ generating, error, results, advanced \} = session/)
  assert.doesNotMatch(create, /const \[generating, setGenerating\] = useState/)
  // Switching to the gallery re-reads the Host index so a finished image appears.
  assert.match(app, /if \(tab !== 'gallery' \|\| !hasState\) return/)
})

test('settings editors keep stable parameter identities instead of array indexes', () => {
  const editors = source('src/client/SettingsEditors.tsx')
  assert.match(editors, /key=\{fieldDraft\.uid\}/)
  assert.doesNotMatch(editors, /<FieldEditor key=\{index\}/)
  assert.doesNotMatch(editors, /updateField\(index,/)
  // Default-model controls must not offer models the Host would reject.
  assert.match(editors, /!model\.enabled \|\| !provider\.enabled/)
})

test('settings page guards unsaved drafts and only sends changed preferences', () => {
  const page = source('src/client/SettingsPage.tsx')
  assert.match(page, /DIRTY_SWITCH_PROMPT/)
  assert.match(page, /window\.confirm\(DIRTY_SWITCH_PROMPT\)/)
  assert.match(page, /preferencesPatch\(savedPrefs, draft/)
  // "Set as default" must not write the rest of the unsaved preference form.
  assert.match(page, /jsonInit\('PUT', \{ defaultModelId: modelId \}\)/)
  assert.match(page, /defaultModelCatalog\(state\.settings\)/)
})

test('saving locks editable fields and deletion cannot hide its failure', () => {
  assert.match(source('src/client/SettingsPage.tsx'), /disabled=\{saving\}/)
  assert.match(source('src/client/SettingsEditors.tsx'), /disabled: busy/)
  assert.match(source('src/client/GalleryPage.tsx'), /if \(!deleting\) onClose\(\)/)
  assert.match(source('src/client/GalleryPage.tsx'), /disabled=\{deleting\}/)
})

test('shared styles are installed once instead of per tool card', () => {
  assert.match(source('src/client/index.tsx'), /ensureStylesInjected\(\)/)
  assert.doesNotMatch(source('src/client/ToolView.tsx'), /<style>/)
  assert.doesNotMatch(source('src/client/App.tsx'), /<style>/)
  assert.match(source('src/client/styles.ts'), /style\.dataset\.imsStyles/)
})

test('verification order is typecheck, then build, then tests', () => {
  const manifest = JSON.parse(source('package.json'))
  const verify = manifest.scripts?.verify
  assert.equal(typeof verify, 'string', 'package.json needs a verify script so the documented order is executable')
  const steps = verify.split('&&').map(step => step.trim())
  assert.deepEqual(steps, ['pnpm run typecheck', 'pnpm run build', 'pnpm test'])
})

test('client bundle materializes through the DSH lazy-CJS loader after build', () => {
  const path = new URL('lib/client.js', root)
  // A missing bundle used to make this test return early and pass silently, so a broken or
  // skipped build shipped green. `pnpm run verify` runs typecheck, build, then tests, so a
  // missing artifact here is a real failure: run `pnpm run build` before `pnpm test`.
  assert.ok(existsSync(path), 'lib/client.js is missing: run `pnpm run build` before `pnpm test`.')
  const bundle = readFileSync(path, 'utf8')
  let registration
  const context = {
    window: { __ModuleLoader__: { load: value => { registration = value } } },
    console,
  }
  vm.runInNewContext(bundle, context, { filename: 'client.js' })
  assert.equal(registration.id, '@hjf2687/dsh-image-studio')
  const exports = registration.factory(specifier => {
    if (specifier === 'react') return {}
    if (specifier === 'react/jsx-runtime') return { Fragment: 'fragment', jsx: () => ({}), jsxs: () => ({}) }
    throw new Error(`Unexpected external: ${specifier}`)
  })
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(Array.from(exports.inject), ['slots'])
})