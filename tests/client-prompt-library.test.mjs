import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PROMPT_LIBRARY_MAX_LIMIT,
  PROMPT_LIBRARY_PAGE_SIZE,
  PROMPT_PRESET_NAME_MAX,
  PROMPT_PRESETS_PATH,
  PROMPT_TARGET,
  appendPresetText,
  appendPresetToTarget,
  appendPromptToken,
  canSavePresetName,
  canSavePresetText,
  collectPresetNames,
  findPresetByName,
  filterPromptPresetsByQuery,
  hasMorePromptEntries,
  hasPromptToken,
  isKnownPresetName,
  isPromptTextField,
  mergePromptEntries,
  mergePromptPresets,
  normalizePresetName,
  normalizePresetText,
  normalizePromptLibraryPage,
  normalizePromptLibraryQuery,
  normalizePromptPresets,
  normalizePromptToken,
  paramTarget,
  promptEntryTagText,
  promptEntryTitle,
  promptEntryToken,
  promptLibraryCountLabel,
  promptLibraryCounts,
  promptLibraryEmptyState,
  promptLibraryPath,
  promptLibrarySearchParams,
  promptPresetDeleteBody,
  promptPresetPayload,
  presetNameKey,
  promptTargetLabel,
  promptTargetText,
  promptTokens,
  removePromptToken,
  replacePromptPresets,
  resolvePromptTarget,
  togglePromptToken,
  toggleTargetToken,
  writePromptTargetText,
} from '../src/client/prompt-library.ts'

const entry = (id, overrides = {}) => ({
  id,
  category: 'lighting',
  tag: `tag${id}`,
  label: `标签${id}`,
  adult: false,
  negative: false,
  ...overrides,
})

const category = (id, overrides = {}) => ({
  id,
  label: id,
  count: 3,
  adult: false,
  negative: false,
  ...overrides,
})

const field = (key, overrides = {}) => ({ key, apiName: key, label: key, type: 'text', ...overrides })

const draft = (overrides = {}) => ({ prompt: '', params: {}, references: [], ...overrides })

test('tokens normalize whitespace and separator noise', () => {
  assert.equal(normalizePromptToken('  soft   light , '), 'soft light')
  assert.equal(normalizePromptToken(',， 猫娘 ，'), '猫娘')
  assert.equal(normalizePromptToken(''), '')
  assert.equal(normalizePromptToken(undefined), '')
  assert.deepEqual(promptTokens('a, b，c'), ['a', 'b', 'c'])
  assert.deepEqual(promptTokens(''), [])
  assert.deepEqual(promptTokens(',,,'), [])
})

test('a tag is appended once with the canonical comma separator', () => {
  assert.equal(appendPromptToken('', 'soft light'), 'soft light')
  assert.equal(appendPromptToken('cat', 'soft light'), 'cat, soft light')
  // Trailing separators are normalized instead of stacking up.
  assert.equal(appendPromptToken('cat, ', 'soft light'), 'cat, soft light')
  assert.equal(appendPromptToken('cat，', 'soft light'), 'cat, soft light')
  // Case and spacing do not create a duplicate.
  assert.equal(appendPromptToken('Cat', 'cat'), 'Cat')
  assert.equal(appendPromptToken('cat', '  CAT '), 'cat')
  assert.equal(appendPromptToken('cat', ''), 'cat')
  assert.equal(hasPromptToken('a, b', 'B'), true)
  assert.equal(hasPromptToken('a, b', 'bc'), false)
})

test('removal is exact, never a substring match, and idempotent', () => {
  assert.equal(removePromptToken('cat, soft light, dog', 'soft light'), 'cat, dog')
  // Removing "cat" must not damage "cato".
  assert.equal(removePromptToken('cato, cat', 'cat'), 'cato')
  assert.equal(removePromptToken('cat', 'cat'), '')
  // Nothing matches: the prompt is returned untouched.
  assert.equal(removePromptToken('cat, dog', 'bird'), 'cat, dog')
  assert.equal(removePromptToken('cat', ''), 'cat')
  // Case-insensitive matching, same as the add path.
  assert.equal(removePromptToken('Cat, dog', 'cat'), 'dog')
})

test('toggle adds then removes exactly the same tag', () => {
  const first = togglePromptToken('a', 'b')
  assert.equal(first.prompt, 'a, b')
  assert.equal(first.added, true)
  const second = togglePromptToken(first.prompt, 'b')
  assert.equal(second.prompt, 'a')
  assert.equal(second.added, false)
  // Clicking twice never duplicates the tag.
  const third = togglePromptToken(second.prompt, 'b')
  assert.equal(third.prompt, 'a, b')
})

test('a tag that itself contains commas is matched as one atomic sequence', () => {
  // Real library data has entries like `hatsune miku, vocaloid`: the comma is
  // part of the tag, so it must never be split into two unrelated toggles.
  const tag = 'hatsune miku, vocaloid'
  assert.equal(hasPromptToken('', tag), false)
  const added = appendPromptToken('photorealistic', tag)
  assert.equal(added, 'photorealistic, hatsune miku, vocaloid')
  // It is present as a whole, and the single sub-token alone is not enough.
  assert.equal(hasPromptToken(added, tag), true)
  assert.equal(hasPromptToken(added, 'hatsune miku'), true)
  assert.equal(hasPromptToken('hatsune miku only', tag), false)
  // Toggling again removes the whole group in one click, not one token.
  const toggled = togglePromptToken(added, tag)
  assert.equal(toggled.prompt, 'photorealistic')
  assert.equal(toggled.added, false)
  // Two clicks are add-then-remove: the group is never appended twice.
  const addOnce = togglePromptToken('', tag)
  assert.equal(addOnce.prompt, tag)
  assert.equal(addOnce.added, true)
  const twice = togglePromptToken(addOnce.prompt, tag)
  assert.equal(twice.prompt, '')
  assert.equal(twice.added, false)
  // Appending an already present group is a no-op.
  assert.equal(appendPromptToken(tag, tag), tag)
  assert.equal(appendPromptToken(added, tag), added)
})

test('sequence matching is ordered and contiguous, not set-like', () => {
  const tag = 'hatsune miku, vocaloid'
  // Same tokens in the wrong order are a different prompt.
  assert.equal(hasPromptToken('vocaloid, hatsune miku', tag), false)
  // A token in between breaks contiguity.
  assert.equal(hasPromptToken('hatsune miku, extra, vocaloid', tag), false)
  // A partly present sequence is not "present" until it was appended whole.
  assert.equal(hasPromptToken('vocaloid', tag), false)
  assert.equal(hasPromptToken('hatsune miku', tag), false)
})

test('a partially present raiden/genshin entry becomes selected', () => {
  // Real data: `raiden shogun (genshin impact), genshin impact` labelled 雷电将军.
  const tag = 'raiden shogun (genshin impact), genshin impact'
  // The user already typed the shared fandom token, so the entry was "partly" there.
  const first = togglePromptToken('genshin impact', tag)
  assert.equal(first.added, true)
  assert.equal(first.prompt, `genshin impact, ${tag}`)
  // The entry now really is present, so the UI shows it selected.
  assert.equal(hasPromptToken(first.prompt, tag), true)
  // A second click removes exactly the appended run and restores the original text.
  const second = togglePromptToken(first.prompt, tag)
  assert.equal(second.added, false)
  assert.equal(second.prompt, 'genshin impact')
  // ...so the entry is not selected again and the cycle can repeat.
  assert.equal(hasPromptToken(second.prompt, tag), false)
  assert.equal(togglePromptToken(second.prompt, tag).prompt, `genshin impact, ${tag}`)
})

test('a partial multi-token entry is appended whole, never token by token', () => {
  const tag = 'hatsune miku, vocaloid'
  // The tail token is present but the entry is not: appending only its head
  // would leave a prompt that never contains the sequence.
  const partial = appendPromptToken('vocaloid', tag)
  assert.equal(partial, `vocaloid, ${tag}`)
  assert.equal(hasPromptToken(partial, tag), true)
  // An already present sequence is still never duplicated.
  assert.equal(appendPromptToken(partial, tag), partial)
  assert.equal(appendPromptToken(tag, tag), tag)
  // The second click drops only the appended run, the user's own token stays.
  assert.equal(togglePromptToken(partial, tag).prompt, 'vocaloid')
})

test('removing a sequence never deletes a neighbouring token', () => {
  const tag = 'hatsune miku, vocaloid'
  // A repeated sub-token right next to the group must survive.
  assert.equal(removePromptToken('keep, hatsune miku, vocaloid, keep', tag), 'keep, keep')
  // Only the matched run is dropped, so identical neighbours elsewhere stay.
  assert.equal(removePromptToken('vocaloid, hatsune miku, vocaloid', tag), 'vocaloid')
  // Nothing matches: untouched.
  assert.equal(removePromptToken('vocaloid, hatsune miku', tag), 'vocaloid, hatsune miku')
  // Case-insensitive on every token of the group.
  assert.equal(removePromptToken('x, Hatsune Miku, VOCALOID, y', tag), 'x, y')
})

test('presets append their whole text without de-duplication', () => {
  assert.equal(appendPresetText('', 'one, two'), 'one, two')
  assert.equal(appendPresetText('before', 'one, two'), 'before, one, two')
  assert.equal(appendPresetText('before', '   '), 'before')
  // The same preset twice is two different authoring decisions.
  assert.equal(appendPresetText(appendPresetText('', 'x'), 'x'), 'x, x')
})

test('the inserted text prefers the original tag and falls back to the label', () => {
  assert.equal(promptEntryToken({ tag: 'soft light', label: '柔光' }), 'soft light')
  assert.equal(promptEntryToken({ tag: '  ', label: '柔光' }), '柔光')
  assert.equal(promptEntryToken({ tag: '', label: '' }), '')
})

test('only text/textarea fields can become an insertion target', () => {
  assert.equal(isPromptTextField({ type: 'text' }), true)
  assert.equal(isPromptTextField({ type: 'textarea' }), true)
  for (const type of ['number', 'integer', 'boolean', 'select', 'size']) {
    assert.equal(isPromptTextField({ type }), false, `${type} cannot hold a tag`)
  }
  assert.equal(isPromptTextField(undefined), false)
})

test('a parameter target survives only while the model exposes that text field', () => {
  const model = { fields: [field('steps', { type: 'number' }), field('negative_prompt', { type: 'textarea' })] }
  const negativeTarget = paramTarget('negative_prompt')
  assert.deepEqual(resolvePromptTarget(negativeTarget, model), negativeTarget)
  // A model switch that drops the field falls back to the main prompt.
  assert.deepEqual(resolvePromptTarget(negativeTarget, { fields: [field('steps', { type: 'number' })] }), PROMPT_TARGET)
  // A field that is no longer free-form text also falls back.
  assert.deepEqual(resolvePromptTarget(negativeTarget, { fields: [field('negative_prompt', { type: 'number' })] }), PROMPT_TARGET)
  assert.deepEqual(resolvePromptTarget(negativeTarget, null), PROMPT_TARGET)
  // The prompt target is always stable, and junk never becomes a parameter target.
  assert.deepEqual(resolvePromptTarget(PROMPT_TARGET, model), PROMPT_TARGET)
  assert.deepEqual(resolvePromptTarget(undefined, model), PROMPT_TARGET)
  assert.deepEqual(resolvePromptTarget(paramTarget(''), model), PROMPT_TARGET)
})

test('the target label names the field or the main prompt', () => {
  const model = { fields: [field('negative_prompt', { label: '负面提示词', type: 'textarea' })] }
  assert.equal(promptTargetLabel(PROMPT_TARGET, model), '主提示词')
  assert.equal(promptTargetLabel(paramTarget('negative_prompt'), model), '负面提示词')
  // A field without a label falls back to its key; a vanished field is the prompt.
  assert.equal(promptTargetLabel(paramTarget('negative_prompt'), { fields: [field('negative_prompt', { label: '  ' })] }), 'negative_prompt')
  assert.equal(promptTargetLabel(paramTarget('gone'), model), '主提示词')
})

test('target text reads and writes only that slice of the draft', () => {
  const current = draft({ prompt: 'sunset', params: { negative_prompt: 'blur' } })
  assert.equal(promptTargetText(current, PROMPT_TARGET), 'sunset')
  assert.equal(promptTargetText(current, paramTarget('negative_prompt')), 'blur')
  // A non-string parameter reads as empty rather than "[object Object]".
  assert.equal(promptTargetText(draft({ params: { negative_prompt: 3 } }), paramTarget('negative_prompt')), '')
  assert.equal(promptTargetText(undefined, PROMPT_TARGET), '')

  const toParam = writePromptTargetText(current, paramTarget('negative_prompt'), 'lowres')
  assert.deepEqual(toParam.params, { negative_prompt: 'lowres' })
  assert.equal(toParam.prompt, 'sunset', 'the positive prompt must stay untouched')
  const toPrompt = writePromptTargetText(current, PROMPT_TARGET, 'sunrise')
  assert.equal(toPrompt.prompt, 'sunrise')
  assert.deepEqual(toPrompt.params, { negative_prompt: 'blur' }, 'parameters must stay untouched')
})

test('an unset parameter keeps the default text visible in its field', () => {
  const model = { fields: [field('negative_prompt', { type: 'textarea', defaultValue: 'blur, lowres' })] }
  const target = paramTarget('negative_prompt')
  const current = draft({ prompt: 'cat' })
  assert.equal(promptTargetText(current, target, model), 'blur, lowres')
  const toggled = toggleTargetToken(current, target, 'bad hands', model)
  assert.equal(toggled.draft.params.negative_prompt, 'blur, lowres, bad hands')
  const appended = appendPresetToTarget(current, target, 'watermark', model)
  assert.equal(appended.params.negative_prompt, 'blur, lowres, watermark')
  assert.equal(appended.prompt, 'cat')
})

test('a negative-category tag is inserted into the current target like any other tag', () => {
  const negativeEntry = entry('n', { negative: true, tag: 'lowres', label: '低分辨率' })
  // Target = the main prompt: the tag goes there, with no special routing.
  const toPrompt = toggleTargetToken(draft({ prompt: 'cat' }), PROMPT_TARGET, promptEntryToken(negativeEntry))
  assert.equal(toPrompt.draft.prompt, 'cat, lowres')
  assert.deepEqual(toPrompt.draft.params, {})
  assert.equal(toPrompt.added, true)
  // Target = a dynamic field: the very same entry writes that field instead.
  const toField = toggleTargetToken(draft({ prompt: 'cat', params: { negative_prompt: 'blur' } }), paramTarget('negative_prompt'), 'lowres')
  assert.equal(toField.draft.prompt, 'cat')
  assert.deepEqual(toField.draft.params, { negative_prompt: 'blur, lowres' })
  // The whole draft (references, other params) is preserved.
  const withRefs = draft({ prompt: 'cat', params: { cfg: 7 }, references: [{ input: { type: 'gallery', id: 'g1' }, name: 'a.png' }] })
  const kept = toggleTargetToken(withRefs, paramTarget('negative_prompt'), 'lowres').draft
  assert.equal(kept.references.length, 1)
  assert.equal(kept.params.cfg, 7)
})

test('presets are appended to the current target, whole and unscoped', () => {
  const presetText = 'cinematic, rim light, 35mm'
  const toPrompt = appendPresetToTarget(draft({ prompt: 'cat' }), PROMPT_TARGET, presetText)
  assert.equal(toPrompt.prompt, `cat, ${presetText}`)
  const toField = appendPresetToTarget(draft({ params: { negative_prompt: 'blur' } }), paramTarget('negative_prompt'), presetText)
  assert.equal(toField.params.negative_prompt, `blur, ${presetText}`)
  assert.equal(toField.prompt, '')
})

test('the query contract keeps every entry and drops the "all" sentinel', () => {
  assert.deepEqual(normalizePromptLibraryQuery(), { query: '', category: '', offset: 0, limit: PROMPT_LIBRARY_PAGE_SIZE })
  const query = normalizePromptLibraryQuery({ query: '  neon  ', category: ' all ', offset: -5, limit: 1000 })
  assert.equal(query.query, 'neon')
  assert.equal(query.category, '')
  assert.equal(query.offset, 0)
  assert.equal(query.limit, PROMPT_LIBRARY_MAX_LIMIT)
  assert.equal(normalizePromptLibraryQuery({ limit: 0 }).limit, 1)
  assert.equal(normalizePromptLibraryQuery({ offset: 'abc' }).offset, 0)
  // No content gate exists on this manual picker.
  assert.equal('includeNsfw' in normalizePromptLibraryQuery(), false)
})

test('the request path only carries search, category and paging', () => {
  const params = promptLibrarySearchParams()
  assert.equal(params.get('limit'), String(PROMPT_LIBRARY_PAGE_SIZE))
  assert.equal(params.get('offset'), '0')
  assert.equal(params.get('category'), null)
  assert.equal(params.get('includeNsfw'), null)
  const filtered = promptLibrarySearchParams({ query: 'cat', category: 'style', offset: 60 })
  assert.equal(filtered.get('category'), 'style')
  assert.equal(filtered.get('offset'), '60')
  assert.equal(filtered.get('includeNsfw'), null)
  assert.match(promptLibraryPath({ query: 'a b' }), /^\/prompt-library\?query=a\+b&offset=0&limit=/)
})

test('the Host page is normalized defensively', () => {
  const page = normalizePromptLibraryPage({
    entries: [entry('a'), { id: 5 }, null, entry('b', { adult: true, negative: true })],
    total: 42,
    offset: 0,
    limit: 60,
    categories: [category('lighting'), { label: 'no id' }],
    presets: [{ id: 'p1', name: '预设', text: 'one, two' }, { id: 'p2', name: 'empty', text: '  ' }],
    warnings: ['bad.json', ''],
  })
  assert.deepEqual(page.entries.map(item => item.id), ['a', 'b'])
  assert.equal(page.entries[1].adult, true)
  assert.equal(page.entries[1].negative, true)
  assert.equal(page.total, 42)
  assert.deepEqual(page.categories.map(item => item.id), ['lighting'])
  assert.deepEqual(page.presets.map(item => item.id), ['p1'])
  assert.deepEqual(page.warnings, ['bad.json'])
  // A legacy or broken payload degrades to an empty page, not a crash.
  const empty = normalizePromptLibraryPage(undefined)
  assert.deepEqual(empty.entries, [])
  assert.deepEqual(empty.categories, [])
  assert.deepEqual(empty.presets, [])
  assert.deepEqual(empty.warnings, [])
  assert.equal(empty.total, 0)
  assert.equal(empty.limit, PROMPT_LIBRARY_PAGE_SIZE)
  // Every preset the Host sends is kept, including adult-labelled ones.
  const all = normalizePromptLibraryPage({ presets: [{ id: 'p1', name: 'a', text: 'x' }, { id: 'p2', name: 'b', text: 'y', adult: true }] })
  assert.deepEqual(all.presets.map(item => item.id), ['p1', 'p2'])
})

test('merged pages never repeat an entry or preset id', () => {
  const merged = mergePromptEntries([entry('a'), entry('b')], [entry('b'), entry('c')])
  assert.deepEqual(merged.map(item => item.id), ['a', 'b', 'c'])
  const presets = mergePromptPresets([{ id: 'p1', name: 'x', text: 'x' }], [{ id: 'p1', name: 'x', text: 'x' }, { id: 'p2', name: 'y', text: 'y' }])
  assert.deepEqual(presets.map(item => item.id), ['p1', 'p2'])
})

test('load-more boundary follows the Host offset', () => {
  assert.equal(hasMorePromptEntries({ entries: [entry('a')], total: 2, offset: 0 }), true)
  assert.equal(hasMorePromptEntries({ entries: [entry('a'), entry('b')], total: 2, offset: 0 }), false)
  assert.equal(hasMorePromptEntries({ entries: [entry('z')], total: 61, offset: 60 }), false)
})

test('the whole library is shown: no category or preset is filtered out', () => {
  // Every category chip the Host sends reaches the drawer, adult-labelled included.
  const categories = [category('lighting'), category('nsfw', { adult: true, label: 'NSFW' })]
  const page = normalizePromptLibraryPage({
    entries: [entry('a'), entry('adult', { adult: true }), entry('negative', { negative: true })],
    categories,
    presets: [{ id: 'p1', name: 'any', text: 'x' }],
  })
  assert.deepEqual(page.entries.map(item => item.id), ['a', 'adult', 'negative'])
  assert.deepEqual(page.categories.map(item => item.id), ['lighting', 'nsfw'])
  assert.equal(page.presets.length, 1)
  // The adult flag stays on the data purely as a label, it never gates rendering.
  assert.equal(page.entries.find(item => item.id === 'adult').adult, true)
})

test('the header counts entries and presets separately', () => {
  assert.deepEqual(promptLibraryCounts({ total: 12, presets: [{}, {}, {}] }), { entries: 12, presets: 3 })
  assert.deepEqual(promptLibraryCounts({ total: '7', presets: [] }), { entries: 7, presets: 0 })
  assert.deepEqual(promptLibraryCounts({ total: -4, presets: 'junk' }), { entries: 0, presets: 0 })
  assert.deepEqual(promptLibraryCounts(undefined), { entries: 0, presets: 0 })
  assert.equal(promptLibraryCountLabel({ entries: 12, presets: 3 }), '12 条词条 · 3 条预设')
  // No presets matched: do not claim a preset count.
  assert.equal(promptLibraryCountLabel({ entries: 12, presets: 0 }), '12 条词条')
  assert.equal(promptLibraryCountLabel({ entries: 0, presets: 2 }), '0 条词条 · 2 条预设')
})

test('an empty entry list with preset matches is not reported as "no match"', () => {
  // All mode, query hits only personal presets: entries=0 but presets match.
  const presetsOnly = promptLibraryEmptyState({ appliedQuery: 'detail', entries: 0, presetMatches: 2 })
  assert.equal(presetsOnly.kind, 'presets-only')
  assert.equal(presetsOnly.text, '用户预设中有 2 条匹配')
  assert.equal(presetsOnly.presetMatches, 2)
  assert.doesNotMatch(presetsOnly.text, /没有匹配/)
  // A real miss still says so.
  assert.equal(promptLibraryEmptyState({ appliedQuery: 'zzz' }).kind, 'no-match')
  assert.equal(promptLibraryEmptyState({}).kind, 'library')
  // Entries present: no empty state at all.
  assert.equal(promptLibraryEmptyState({ appliedQuery: 'x', entries: 3 }).text, '')
  assert.equal(promptLibraryEmptyState({ entries: 1 }).kind, 'library')
  // Without a query, matching presets must not turn the library into a "match".
  assert.equal(promptLibraryEmptyState({ entries: 0, presetMatches: 4 }).kind, 'library')
})

test('an entry shows the real tag as a secondary line', () => {
  // Chinese label plus the English tag that is actually inserted.
  assert.equal(promptEntryTagText({ tag: 'soft light', label: '柔光' }), 'soft light')
  // The tag is not repeated when it already is the label.
  assert.equal(promptEntryTagText({ tag: 'soft light', label: 'soft light' }), '')
  assert.equal(promptEntryTagText({ tag: '', label: '柔光' }), '')
  // A multi-token tag is shown whole, comma included.
  assert.equal(promptEntryTagText({ tag: 'hatsune miku, vocaloid', label: '初音未来' }), 'hatsune miku, vocaloid')
})

test('the tooltip keeps label, alias, tag and description without repeating itself', () => {
  assert.equal(promptEntryTitle({ tag: 'soft light', label: '柔光' }), '柔光｜soft light')
  assert.equal(promptEntryTitle({ tag: 'soft light', label: '柔光', alias: '柔光光' }), '柔光｜柔光光｜soft light')
  assert.equal(promptEntryTitle({ tag: 'soft light', label: '柔光', description: '用于影棚光' }), '柔光｜soft light｜用于影棚光')
  // A label that equals the tag is not printed twice.
  assert.equal(promptEntryTitle({ tag: 'soft light', label: 'soft light' }), 'soft light')
  assert.equal(promptEntryTitle({ tag: '', label: '柔光' }), '柔光')
})

test('the preset write contract mirrors the Host routes and limits', () => {
  assert.equal(PROMPT_PRESETS_PATH, '/prompt-library/presets')
  assert.deepEqual(promptPresetPayload('  我的预设  ', '  a, b  '), { name: '我的预设', text: 'a, b' })
  assert.deepEqual(promptPresetDeleteBody(' 我的预设 '), { name: '我的预设' })
  // Inner line breaks in preset text are preserved, edges are trimmed.
  assert.equal(normalizePresetText('\n line one\nline two \n'), 'line one\nline two')
  // Names only trim edges, matching the Host's exact-name key.
  assert.equal(normalizePresetName('a\n\tb'), 'a\n\tb')
  assert.equal(normalizePresetName('x'.repeat(200)).length, PROMPT_PRESET_NAME_MAX)
  assert.equal(normalizePresetName(undefined), '')
})

test('an empty name or empty target text cannot be saved', () => {
  assert.equal(canSavePresetName(''), false)
  assert.equal(canSavePresetName('   '), false)
  assert.equal(canSavePresetName('ok'), true)
  assert.equal(canSavePresetText(''), false)
  assert.equal(canSavePresetText(' \n '), false)
  assert.equal(canSavePresetText('some text'), true)
  assert.equal(canSavePresetName(undefined), false)
  assert.equal(canSavePresetText(undefined), false)
})

test('an existing preset name is detected case-sensitively before overwrite', () => {
  const presets = [{ id: 'p1', name: 'Portrait', text: 'x' }]
  assert.equal(findPresetByName(presets, 'portrait'), undefined)
  assert.equal(findPresetByName(presets, ' PORTRAIT '), undefined)
  assert.equal(findPresetByName(presets, ' Portrait ')?.id, 'p1')
  assert.equal(findPresetByName(presets, 'landscape'), undefined)
  assert.equal(findPresetByName(presets, ''), undefined)
  assert.equal(findPresetByName(undefined, 'portrait'), undefined)
})

test('an overwrite is detected even when the search filtered the clash away', () => {
  // The page's `presets` list is filtered by the active query, so a name that
  // was seen before must still be treated as taken.
  const seen = collectPresetNames(new Set(), [{ id: 'p1', name: 'Portrait', text: 'x' }])
  assert.equal(isKnownPresetName(seen, 'portrait'), false)
  assert.equal(isKnownPresetName(seen, ' Portrait '), true)
  assert.equal(isKnownPresetName(seen, ' PORTRAIT '), false)
  assert.equal(isKnownPresetName(seen, 'landscape'), false)
  assert.equal(isKnownPresetName(seen, ''), false)
  assert.equal(isKnownPresetName(undefined, 'portrait'), false)
  // Deleting removes the clash again, saving adds it back.
  assert.equal(isKnownPresetName(seen, 'new'), false)
  seen.add(presetNameKey('  New  '))
  assert.equal(isKnownPresetName(seen, 'Portrait'), true)
  seen.delete(presetNameKey('Portrait'))
  assert.equal(isKnownPresetName(seen, 'Portrait'), false)
})

test('a preset write answer replaces the local list without touching the rest', () => {
  const current = [{ id: 'p1', name: 'old', text: 'x' }]
  const payload = { presets: [{ id: 'p1', name: 'old', text: 'x' }, { id: 'p2', name: 'new', text: 'y' }] }
  assert.deepEqual(replacePromptPresets(current, payload).map(item => item.id), ['p1', 'p2'])
  // A delete answer shrinks the list.
  assert.deepEqual(replacePromptPresets(current, { presets: [] }), [])
  // An unreadable answer must not wipe what the drawer shows.
  assert.deepEqual(replacePromptPresets(current, undefined), current)
  assert.deepEqual(replacePromptPresets(current, { presets: 'junk' }), current)
  assert.deepEqual(normalizePromptPresets({ presets: [{ id: 'p1', name: 'a', text: 'x' }, { id: 'p2', name: 'b', text: '  ' }] }).map(item => item.id), ['p1'])
})

test('preset write responses stay inside the current name/text search', () => {
  const presets = [
    { id: 'p1', name: '霓虹人像', text: 'cinematic, neon light' },
    { id: 'p2', name: '森林少女', text: 'forest, sunbeams' },
    { id: 'p3', name: '夜景', text: 'Neon City, rain' },
  ]
  assert.deepEqual(filterPromptPresetsByQuery(presets, 'neon').map(item => item.id), ['p1', 'p3'])
  assert.deepEqual(filterPromptPresetsByQuery(presets, '森林 sunbeams').map(item => item.id), ['p2'])
  assert.deepEqual(filterPromptPresetsByQuery(presets, '').map(item => item.id), ['p1', 'p2', 'p3'])
  assert.deepEqual(filterPromptPresetsByQuery(presets, 'missing'), [])
})
