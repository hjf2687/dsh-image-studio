import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../', import.meta.url)
const source = path => readFileSync(new URL(path, root), 'utf8')

/** Comments may explain a rejected mechanism; assertions run on code only. */
function code(path) {
  return source(path)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

test('the prompt library is inline collapsible content, not a tab or a modal', () => {
  const create = source('src/client/CreatePage.tsx')
  const drawer = source('src/client/PromptLibrary.tsx')
  const app = source('src/client/App.tsx')
  // Folding control lives in the prompt card and reports its expanded state.
  assert.match(create, /aria-expanded=\{libraryOpen\}/)
  assert.match(create, /aria-controls="ims-prompt-library"/)
  assert.match(create, /<PromptLibrary/)
  // No extra main tab and no dialog semantics for the drawer.
  assert.doesNotMatch(app, /提示词库/)
  assert.doesNotMatch(drawer, /role="dialog"|aria-modal|ims-modal-backdrop/)
  assert.doesNotMatch(drawer, /useDialogFocus/)
  // The drawer only appears while expanded, inside the page.
  assert.match(drawer, /className="ims-library-drawer"/)
})

test('the drawer speaks the paged Host prompt-library contract', () => {
  const api = source('src/client/api.ts')
  const drawer = source('src/client/PromptLibrary.tsx')
  assert.match(api, /export async function fetchPromptLibrary/)
  assert.match(api, /promptLibraryPath\(input\)/)
  assert.match(drawer, /fetchPromptLibrary\(\{/)
  for (const key of ['query', 'category', 'offset', 'limit']) {
    assert.match(drawer, new RegExp(`${key}[,:]`), `the request must send ${key}`)
  }
})

test('stale prompt-library answers are dropped by sequence, never aborted', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  assert.match(drawer, /createSequenceGuard\(\)/)
  assert.match(drawer, /sequence\.issue\(\)/)
  assert.match(drawer, /sequence\.isLatest\(token\)/)
  assert.doesNotMatch(drawer, /AbortController|\.abort\(|signal:/)
})

test('the drawer is a pure manual picker: no NSFW switch and no content gate', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  const logic = code('src/client/prompt-library.ts')
  // The user asked only for manual picking, so no opt-in control exists.
  assert.doesNotMatch(drawer, /显示 NSFW|includeNsfw|hiddenAdultPresets|visiblePromptCategories/)
  assert.doesNotMatch(logic, /includeNsfw|visiblePromptCategories|categoryRequiresNsfw|hiddenAdultPresets|visiblePromptPresets/)
  // Every category chip is rendered straight from the Host page.
  assert.match(drawer, /\{categories\.map\(/)
  // Personal presets keep their own chip, clearly separated from library categories.
  assert.match(drawer, />用户预设</)
})

test('there is no automatic content routing: every entry writes the focused target', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  const logic = code('src/client/prompt-library.ts')
  const create = source('src/client/CreatePage.tsx')
  // The old negative-routing helpers and their warnings are gone for good.
  for (const gone of ['negativeFieldFor', 'entryTargetFor', 'toggleNegativeParams', 'negativeUnavailable', 'negativeFieldValue', 'shouldExplainNegativeUnavailable', 'NEGATIVE_PARAM_KEYS', 'NEGATIVE_UNAVAILABLE_MESSAGE']) {
    assert.doesNotMatch(logic, new RegExp(gone), `${gone} must be removed from the shared logic`)
    assert.doesNotMatch(drawer, new RegExp(gone), `${gone} must be removed from the drawer`)
  }
  assert.doesNotMatch(drawer, /ims-library-hint|不会写入正向提示词/)
  // One target-aware toggle serves every entry, negative-labelled or not.
  assert.match(drawer, /toggleTargetToken\(current, target, token, model\)/)
  assert.match(logic, /export function toggleTargetToken/)
  // The create page owns the target and passes it down.
  assert.match(create, /setLibraryTarget\(PROMPT_TARGET\)/)
  assert.match(create, /target=\{insertTarget\}/)
})

test('the create page remembers the last focused editable text', () => {
  const create = source('src/client/CreatePage.tsx')
  const field = source('src/client/DynamicField.tsx')
  // The main prompt textarea sets the prompt target on focus.
  assert.match(create, /aria-label="生图提示词"[\s\S]{0,400}onFocus=\{\(\) => setLibraryTarget\(PROMPT_TARGET\)\}/)
  // Every dynamic field gets an onFocus that records its own key.
  assert.ok(create.includes('onFocus={() => setLibraryTarget(paramTarget(field.key))}'), 'dynamic fields must report their key')
  // DynamicField only wires onFocus onto text/textarea controls.
  assert.match(field, /onFocus\?: \(\) => void/)
  assert.match(field, /focusProps = onFocus !== undefined && \(field\.type === 'text' \|\| field\.type === 'textarea'\)/)
  assert.match(field, /<textarea \{\.\.\.common\} \{\.\.\.focusProps\}/)
  // A model switch invalidates a parameter target instead of keeping it.
  assert.match(create, /resolvePromptTarget\(libraryTarget, model\)/)
})

test('the drawer shows the insertion target and keeps it stable while browsing', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  // Visible label: “插入到：主提示词 / 字段label”.
  assert.match(drawer, /插入到：/)
  assert.match(drawer, /promptTargetLabel\(target, model\)/)
  // Search, chips and cards never reassign the target: only the create page does.
  assert.doesNotMatch(drawer, /setLibraryTarget|onFocus=\{/)
  assert.match(drawer, /promptTargetText\(draft, target, model\)/)
})

test('draft writes stay functional updates so uploads and edits are not clobbered', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  assert.match(drawer, /setDraft\(current =>/)
  // The drawer must not replace the whole draft with a stale value.
  assert.doesNotMatch(drawer, /setDraft\(\{/)
  const create = source('src/client/CreatePage.tsx')
  assert.match(create, /setDraft=\{setDraft\}/)
})

test('a negative-category tag is shown and inserted like any ordinary tag', () => {
  const logic = source('src/client/prompt-library.ts')
  // The target writers touch exactly one slice of the draft.
  assert.match(logic, /export function writePromptTargetText/)
  assert.match(logic, /return \{ \.\.\.draft, prompt: text \}/)
  assert.match(logic, /return \{ \.\.\.draft, params: \{ \.\.\.draft\.params, \[target\.key\]: text \} \}/)
  // Nothing inspects entry.negative to decide a destination or a label any more.
  assert.doesNotMatch(logic, /entry\.negative \? |entryTargetFor|negativeFieldFor/)
  const drawer = code('src/client/PromptLibrary.tsx')
  // No dedicated 负面 badge or styling: it is just another entry card.
  assert.doesNotMatch(drawer, /ims-library-badge-negative|>负面</)
})

test('reaching the grid bottom auto-loads the next Host page', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  // The cursor is the Host's own next offset, not the merged array length.
  assert.match(drawer, /setNextOffset\(result\.offset \+ result\.entries\.length\)/)
  assert.match(drawer, /mergePromptEntries\(current, result\.entries\)/)
  // The grid scroll edge drives paging; there is no manual「加载更多」affordance.
  assert.match(drawer, /onScroll=\{handleGridScroll\}/)
  assert.match(drawer, /loadMore\(\)/)
  assert.match(drawer, /loadingMoreRef\.current/)
  assert.doesNotMatch(drawer, /加载更多|ims-library-footer/)
  assert.doesNotMatch(drawer, /load\(entries\.length, false\)/)
})

test('the drawer is keyboard reachable and reuses the existing icon set', () => {
  const drawer = code('src/client/PromptLibrary.tsx')
  const create = code('src/client/CreatePage.tsx')
  const icons = source('src/client/icons.tsx')
  // Escape collapses; focus returns to the controlling toggle.
  assert.match(drawer, /event\.key !== 'Escape'/)
  assert.match(create, /libraryToggle\.current\?\.focus\(\)/)
  assert.match(create, /aria-expanded=\{libraryOpen\}/)
  // Selected state is announced, not just colored.
  assert.match(drawer, /aria-pressed=/)
  // Only the shared Icon component is used; no new dependency or icon font.
  assert.match(drawer, /<Icon name="(folder|tag|search|close|chevron|warning|plus)"/)
  assert.match(icons, /export function Icon/)
  assert.doesNotMatch(drawer, /from '(lucide-react|@heroicons|react-icons|antd|@mui)/)
})

test('entries show the inserted English tag next to the Chinese label', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  // The secondary line is the tag itself, so the user sees what gets inserted.
  assert.match(drawer, /promptEntryTagText\(entry\)/)
  assert.match(drawer, /ims-library-entry-tag/)
  // One compact secondary line: the alias is merged in, never a third row.
  assert.doesNotMatch(drawer, /ims-library-entry-alias/)
  // The tooltip keeps label, alias, tag and description.
  assert.match(drawer, /promptEntryTitle\(entry\)/)
  const styles = source('src/client/styles.ts')
  assert.match(styles, /\.ims-library-entry-tag\{[^}]*text-overflow:ellipsis/)
  assert.match(styles, /\.ims-library-entry-tag\{[^}]*white-space:nowrap/)
  assert.match(styles, /\.ims-library-entry\{[^}]*overflow:hidden/)
})

test('a multi-token entry stays atomic through the shared logic', () => {
  const logic = source('src/client/prompt-library.ts')
  // One library tag may be a comma sequence; has/append/remove all match it whole.
  assert.match(logic, /export function tokenSequence/)
  assert.match(logic, /function sequenceIndex/)
  assert.match(logic, /export function hasPromptToken/)
  assert.match(logic, /export function removePromptToken/)
  // A partly present sequence is appended whole, so the entry can become selected.
  assert.doesNotMatch(logic, /sequence\.filter\(/)
  assert.ok(logic.includes("joinTail(base, sequence.join(', '))"), 'the whole sequence is appended')
})

test('personal presets can be saved and deleted through the Host routes', () => {
  const api = source('src/client/api.ts')
  const drawer = source('src/client/PromptLibrary.tsx')
  const logic = source('src/client/prompt-library.ts')
  // One path, two verbs; the answer is always the authoritative { presets }.
  assert.match(logic, /export const PROMPT_PRESETS_PATH = '\/prompt-library\/presets'/)
  assert.match(api, /export async function savePromptPreset/)
  assert.match(api, /export async function deletePromptPreset/)
  assert.match(api, /jsonInit\('POST', promptPresetPayload\(name, text\)\)/)
  assert.match(api, /jsonInit\('DELETE', promptPresetDeleteBody\(name\)\)/)
  // The drawer calls the API helpers and merges only the returned preset list.
  assert.match(drawer, /await savePromptPreset\(name, text\)/)
  assert.match(drawer, /await deletePromptPreset\(preset\.name\)/)
  assert.match(drawer, /replacePromptPresets\(current, \{ presets: next \}\)/)
  // Saving must not reload the whole library.
  assert.doesNotMatch(drawer, /savePromptPreset[\s\S]{0,300}fetchPromptLibrary/)
})

test('deleting a preset and overwriting a name both ask the user first', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  // Cards carry a small × in the corner that confirms before deleting.
  assert.match(drawer, /ims-library-preset-delete/)
  assert.match(drawer, /window\.confirm\(`删除预设/)
  // Overwrite detection covers presets the current search filtered out of view.
  assert.match(drawer, /collectPresetNames\(knownPresetNames, result\.presets\)/)
  assert.match(drawer, /findPresetByName\(presets, name\) \|\| isKnownPresetName\(knownPresetNames, name\)/)
  // Saving and deleting keep the seen-name set in step with the Host.
  assert.match(drawer, /collectPresetNames\(knownPresetNames, next\)\.add\(presetNameKey\(name\)\)/)
  assert.match(drawer, /knownPresetNames\.delete\(presetNameKey\(preset\.name\)\)/)
  // Saving asks for a name inline (the desktop webview has no native prompt)
  // and asks about an overwrite inline too.
  assert.match(drawer, /ims-library-preset-save/)
  assert.match(drawer, /预设名称/)
  assert.match(drawer, /presetOverwriteName/)
  assert.match(drawer, /已存在预设“\{presetOverwriteName\}”，要覆盖吗？/)
  assert.match(drawer, /canSavePresetText\(text\)/)
  assert.match(drawer, /canSavePresetName\(name\)/)
  assert.doesNotMatch(drawer, /window\.prompt/)
})

test('saving and deleting report pending and error states', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  assert.match(drawer, /const \[presetBusy, setPresetBusy\] = useState\(false\)/)
  assert.match(drawer, /const \[presetError, setPresetError\] = useState\(''\)/)
  assert.match(drawer, /const \[presetNotice, setPresetNotice\] = useState\(''\)/)
  assert.match(drawer, /role="alert">\{presetError\}/)
  // The per-card delete button is disabled while a write is in flight.
  assert.match(drawer, /disabled=\{busy\}/)
  assert.match(drawer, /busy=\{presetBusy\}/)
  // The save button is disabled only while a write is in flight; an empty
  // target stays clickable so the handler can explain what is missing.
  assert.match(drawer, /disabled=\{presetBusy\}/)
  assert.match(drawer, /当前插入目标还是空的/)
})

test('the grid is four compact columns on wide desktop, three on medium and two on phones', () => {
  const styles = source('src/client/styles.ts')
  // Desktop: exactly 4 columns, no auto-fill.
  assert.match(styles, /\.ims-library-grid\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/)
  assert.match(styles, /\.ims-library-presets\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  assert.doesNotMatch(styles, /\.ims-library-grid\{[^}]*auto-fill/)
  // The create page gives the drawer less width below 1300px: 3 columns.
  assert.match(styles, /@media\(max-width:1300px\)\{\.ims-library-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}\}/)
  // ≤560px: 2 columns.
  assert.match(styles, /@media\(max-width:560px\)\{[\s\S]*?\.ims-library-grid,\.ims-library-presets\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
})

test('entry cards are compact and the body scrolls internally instead of stretching the page', () => {
  const styles = source('src/client/styles.ts')
  // Fixed 44px entry buttons, never min-height only; presets keep their 64px body.
  assert.match(styles, /\.ims-library-entry\{[^}]*height:44px/)
  assert.match(styles, /\.ims-library-preset\{[^}]*height:64px/)
  assert.doesNotMatch(styles, /\.ims-library-entry\{[^}]*min-height/)
  // ~280px cap with internal vertical scrolling on both grids.
  assert.match(styles, /\.ims-library-grid\{[^}]*max-height:280px;[^}]*overflow-y:auto/)
  assert.match(styles, /\.ims-library-presets\{[^}]*max-height:280px;[^}]*overflow-y:auto/)
  // Category chips still scroll horizontally.
  assert.match(styles, /\.ims-library-chips\{[^}]*overflow-x:auto/)
  // The old manual footer is gone; only a passive loading line remains.
  assert.doesNotMatch(styles, /\.ims-library-footer\{/)
  assert.match(styles, /\.ims-library-more\{[^}]*justify-content:center/)
})

test('the save button renders for an empty preset list too', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  // The whole preset view is one fragment: empty state, status, then the save button.
  const branch = drawer.slice(drawer.indexOf(': presetsMode'), drawer.indexOf(': shownEntries.length === 0'))
  assert.ok(branch.length > 0, 'the presets branch must exist')
  assert.match(branch, /presets\.length === 0/)
  assert.match(branch, /还没有个人预设/)
  assert.match(branch, /ims-library-presets/)
  // The button and the preset status lines follow the conditional grid, so neither
  // "all presets deleted" nor "search matched no preset" can hide the only way
  // to create the first preset.
  const add = branch.indexOf('ims-library-preset-add')
  assert.ok(add > branch.indexOf('还没有个人预设'), 'the save button must not be inside the empty-state arm')
  assert.ok(add > branch.indexOf('ims-library-presets'), 'the save button must not be inside the non-empty arm')
  assert.ok(add > branch.indexOf('{presetError'), 'the preset error must also be available with an empty list')
  assert.ok(add > branch.indexOf('{presetNotice'), 'the preset notice must also be available with an empty list')
  // Still exactly one save affordance. It stays clickable when the target is
  // empty so the handler can explain why; only presetBusy disables it.
  assert.equal(branch.split('保存当前文本为预设').length - 1, 1)
  assert.match(branch, /disabled=\{presetBusy\}/)
  assert.match(branch, /ims-library-preset-save/)
  assert.match(branch, /预设名称/)
  assert.doesNotMatch(drawer, /window\.prompt/)
  assert.match(drawer, /当前插入目标还是空的/)
})

test('no extra bulk features were added to the drawer', () => {
  const drawer = source('src/client/PromptLibrary.tsx')
  // The user explicitly asked not to add select-all, AI helpers or filters.
  assert.doesNotMatch(drawer, /全选|selectAll|SelectAll|批量添加|AI 推荐|image_studio_prompt_library/)
})
