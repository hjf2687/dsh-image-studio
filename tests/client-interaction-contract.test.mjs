import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../', import.meta.url)
const source = path => readFileSync(new URL(path, root), 'utf8')
const code = path => source(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

test('gallery cards and picker use thumbnails while detail explicitly loads original', () => {
  const gallery = code('src/client/GalleryPage.tsx')
  const create = code('src/client/CreatePage.tsx')
  assert.match(gallery, /const media = galleryMediaDisplay\(image\)/)
  assert.match(create, /const media = galleryMediaDisplay\(image\)/)
  assert.match(gallery, /galleryMediaDisplay\(image, \{ original: true \}\)/)
  assert.doesNotMatch(gallery, /<img src=\{image\.url\}/)
  assert.doesNotMatch(create, /<img src=\{image\.url\}/)
  assert.match(gallery, /width=\{media\.width\} height=\{media\.height\}/)
  assert.match(create, /width=\{media\.width\} height=\{media\.height\}/)
  assert.match(gallery, /style=\{galleryMediaStyle\(media\)\}/)
  assert.match(gallery, /media\.thumbnail && media\.src !== image\.url/)
  assert.match(create, /media\.thumbnail && media\.src !== image\.url/)
})

test('invalid advanced parameters expand and focus after render', () => {
  const create = code('src/client/CreatePage.tsx')
  assert.match(create, /setParamErrors\(errors\)/)
  assert.match(create, /studioError\('validation', issues\[0\]!\.message\)/)
  assert.match(create, /fields\.find\([^\n]+\)\?\.advanced\) setAdvanced\(true\)/)
  assert.match(create, /requestAnimationFrame\(\(\) => requestAnimationFrame/)
  assert.match(create, /querySelectorAll<HTMLElement>\('\[data-param-key\]'\)/)
})

test('upload, validation, generation, and network failures have separate UI', () => {
  const create = code('src/client/CreatePage.tsx')
  assert.match(create, /studioError\('upload'/)
  assert.match(create, /studioError\('validation'/)
  assert.match(create, /asStudioError\(reason\)/)
  assert.match(create, /STUDIO_ERROR_TITLES\[issue\.kind\]/)
})

test('dirty drafts and generation register beforeunload and guard top-level navigation', () => {
  const app = code('src/client/App.tsx')
  const create = code('src/client/CreatePage.tsx')
  assert.match(app, /window\.addEventListener\('beforeunload', warn\)/)
  assert.match(app, /window\.removeEventListener\('beforeunload', warn\)/)
  assert.match(app, /navigationWarning\(navigation\)/)
  assert.match(app, /confirmLeave\(\)/)
  assert.match(app, /goTab\('create'\)/)
  assert.match(app, /goTab\('gallery'\)/)
  assert.match(app, /goTab\('settings'\)/)
  assert.match(create, /createDraftDirty\(draft, defaultsForModel\(model\), model\?\.id\)/)
  assert.match(create, /onNavigationStateChange\(\{ dirty:[\s\S]*generating \}\)/)
})

test('unmount invalidates in-flight reads and duplicate uploads release their fresh preview', () => {
  const create = code('src/client/CreatePage.tsx')
  assert.match(create, /useEffect\(\(\) => \(\) => \{[\s\S]{0,180}epoch\.bump\(\)/)
  assert.match(create, /if \(!added\.added\) return false/)
  assert.match(code('src/client/create-upload.ts'), /if \(!options\.onReference\(result\.reference\)\) \{ releaseReference/)
})

test('modals use native top-layer dialog semantics without a portal dependency', () => {
  for (const path of ['src/client/GalleryPage.tsx', 'src/client/CreatePage.tsx']) {
    const text = code(path)
    assert.match(text, /<ModalLayer>/)
    assert.match(text, /role="dialog"/)
    assert.match(text, /aria-modal="true"/)
    assert.match(text, /tabIndex=\{-1\}/)
  }
  const modal = code('src/client/ModalLayer.tsx')
  assert.match(modal, /<dialog ref=\{ref\}/)
  assert.match(modal, /dialog\.showModal\(\)/)
  assert.doesNotMatch(modal, /react-dom|createPortal|isolateModalBackground/)
  assert.match(code('src/client/gallery-dialog-focus.ts'), /document\.addEventListener\('focusin', keepFocusInside\)/)
})

test('settings tree is an ordinary nested list with aria-current, not ARIA tree roles', () => {
  const settings = code('src/client/SettingsPage.tsx')
  assert.match(settings, /<ul className="ims-tree-list" aria-label="供应商和模型">/)
  assert.match(settings, /<ul className="ims-tree-children">/)
  assert.match(settings, /aria-current=\{current \? 'page' : undefined\}/)
  assert.doesNotMatch(settings, /role="tree(item)?"|role="group"/)
})

test('settings reports preference/editor dirty state and App keeps the active-page guard current', () => {
  const settings = code('src/client/SettingsPage.tsx')
  const app = code('src/client/App.tsx')
  assert.match(settings, /onNavigationStateChange\(\{ dirty: dirty \|\| editorDirty, generating: false \}\)/)
  assert.match(settings, /setPreferenceEdits\(\{\}\)/)
  assert.match(settings, /setEditorDirty\(false\)/)
  assert.match(app, /setSettingsNavigationState/)
  assert.match(app, /onNavigationStateChange=\{setSettingsNavigationState\}/)
  assert.match(app, /dirty: tab === 'settings' \? settingsNavigation\.dirty : createNavigation\.dirty/)
  assert.match(app, /generating: createNavigation\.generating/)
  assert.match(app, /\}, \[state, confirmLeave, draftEpoch\]\)/)
})

test('video detail controls are not nested inside a navigation link', () => {
  const gallery = code('src/client/GalleryPage.tsx')
  assert.match(gallery, /<video[^>]*controls[^>]*\/><a className="ims-button ims-secondary" href=\{original\.src\} target="_blank"/)
  assert.doesNotMatch(gallery, /<a className="ims-detail-image"[^>]*>\{kind === 'video'/)
})

test('native modal focus handling does not capture a stale opener or fight focusin', () => {
  for (const path of ['src/client/GalleryPage.tsx', 'src/client/CreatePage.tsx']) {
    assert.match(code(path), /nativeModal: true/)
  }
  const focus = code('src/client/gallery-dialog-focus.ts')
  assert.match(focus, /if \(!nativeModal\) restore\.capture/)
  assert.match(focus, /if \(!nativeModal\) document\.addEventListener\('focusin', keepFocusInside\)/)
  assert.match(focus, /if \(!nativeModal && visibleRef\.current\) restore\.restore\(\)/)
})

test('gallery and picker videos use square thumbnail styling', () => {
  const styles = code('src/client/styles.ts')
  assert.match(styles, /\.ims-art-image img,\.ims-art-image video\{[^}]*object-fit:cover/)
  assert.match(styles, /\.ims-picker-grid img,\.ims-picker-grid video\{[^}]*aspect-ratio:1[^}]*object-fit:cover/)
})

test('settings status icons have screen-reader text and parameter errors expand ARIA state', () => {
  const settings = code('src/client/SettingsPage.tsx')
  const editors = code('src/client/SettingsEditors.tsx')
  assert.match(settings, /<span className="ims-sr-only">默认模型<\/span>/)
  assert.match(settings, /<span className="ims-sr-only">\{provider\.enabled \? '已启用' : '已停用'\}<\/span>/)
  assert.match(settings, /!blocked && <span className="ims-sr-only">已启用<\/span>/)
  assert.match(editors, /const open = expanded \|\| hasErrors/)
  assert.match(editors, /aria-expanded=\{open\}/)
  assert.match(editors, /\{open && <div className="ims-parameter-body">/)
})
