import test from 'node:test'
import assert from 'node:assert/strict'
const draft = await import('../src/client/settings/draft.ts')
const {
  createUid,
  toFieldDrafts,
  fromFieldDrafts,
  addFieldDraft,
  updateFieldDraft,
  updateFieldDefaultText,
  setFieldOptionsText,
  removeFieldDraft,
  duplicateFieldKeys,
  nextParameterKey,
  parseOptionsText,
  optionsToText,
  parseNumberDefault,
  validateNumberConstraints,
  preferencesFromSettings,
  preferencesSignature,
  preferencesPatch,
  preferencesDirty,
  defaultModelCatalog,
  defaultModelEligible,
  blockedDefaultReason,
  providerDeleteMessage,
  shouldConfirmSwitch,
} = draft

const provider = (id, enabled = true, name = id) => ({ id, name, protocol: 'openai-images', baseUrl: 'https://example.test/v1', enabled, hasApiKey: false, headerNames: [] })
const model = (id, providerId, enabled = true, name = id) => ({ id, providerId, name, remoteName: name, enabled, fields: [], reference: { mode: 'none' } })
const settings = () => ({
  providers: [provider('p1'), provider('p2', false, '停用供应商')],
  models: [model('m1', 'p1'), model('m2', 'p1', false), model('m3', 'p2'), model('m4', 'gone')],
  defaultModelId: 'm1',
  imageDirectory: '/data/images',
  autonomy: 'smart',
})

let sequence = 0
const uid = () => `uid-${++sequence}`

test('numeric defaults accept partial input and reject invalid saved values', () => {
  assert.deepEqual(parseNumberDefault('1.', 'number'), { ok: true, value: 1 })
  assert.deepEqual(parseNumberDefault('-1', 'integer'), { ok: true, value: -1 })
  assert.deepEqual(parseNumberDefault('0.5', 'number'), { ok: true, value: 0.5 })
  assert.equal(parseNumberDefault('-', 'number').ok, false)
  assert.equal(parseNumberDefault('1.5', 'integer').ok, false)
  assert.equal(parseNumberDefault('Infinity', 'number').ok, false)
  const drafts = toFieldDrafts([
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', min: 1, max: 10, step: 2, defaultValue: 3 },
    { key: 'scale', apiName: 'scale', label: '比例', type: 'number', min: 0, max: 1, step: 0.5, defaultValue: 0.3 },
  ])
  const issues = validateNumberConstraints(drafts.map(item => item.field), drafts)
  assert.deepEqual(issues.map(issue => issue.key), ['steps', 'scale'])
  assert.ok(issues.every(issue => issue.uid))
  const editable = toFieldDrafts([{ key: 'scale', apiName: 'scale', label: '比例', type: 'number', defaultValue: 0.5 }])
  const changed = updateFieldDraft(editable, editable[0].uid, { type: 'integer' })
  assert.equal(changed[0].field.defaultValue, 0.5)
  assert.equal(changed[0].defaultText, '0.5')
  const typed = updateFieldDefaultText(changed, changed[0].uid, '2.')
  assert.equal(fromFieldDrafts(typed)[0].defaultValue, 2)
})

test('field drafts keep a stable uid independent of array position', () => {
  const drafts = toFieldDrafts([
    { key: 'size', apiName: 'size', label: '尺寸', type: 'select', options: [{ value: '1024x1024', label: '方形' }] },
    { key: 'seed', apiName: 'seed', label: '种子', type: 'integer' },
  ], uid)
  assert.deepEqual(drafts.map(item => item.uid), ['uid-1', 'uid-2'])
  assert.equal(new Set(drafts.map(item => item.uid)).size, drafts.length)

  // Reorder + remove: the surviving rows must keep their own option text.
  const reordered = [drafts[1], drafts[0]]
  const pruned = removeFieldDraft(reordered, 'uid-2')
  assert.deepEqual(pruned.map(item => item.uid), ['uid-1'])
  assert.equal(pruned[0].optionsText, '1024x1024=方形')
})

test('option text never leaks between rows after a delete', () => {
  let drafts = toFieldDrafts([
    { key: 'a', apiName: 'a', label: 'A', type: 'select', options: [{ value: '1', label: '一' }] },
    { key: 'b', apiName: 'b', label: 'B', type: 'select', options: [{ value: '2', label: '二' }] },
  ], uid)
  drafts = setFieldOptionsText(drafts, 'uid-3', '1=一\n1.5=一又二分之一')
  drafts = removeFieldDraft(drafts, 'uid-3')
  drafts = setFieldOptionsText(drafts, 'uid-4', '2=二')
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].field.options.length, 1)
  assert.deepEqual(drafts[0].field.options[0], { value: '2', label: '二' })
  assert.equal(drafts[0].optionsText, '2=二')
})

test('field updates are bound to the uid, not the index', () => {
  const drafts = toFieldDrafts([
    { key: 'a', apiName: 'a', label: 'A', type: 'text' },
    { key: 'b', apiName: 'b', label: 'B', type: 'text' },
  ], uid)
  const updated = updateFieldDraft(drafts, 'uid-6', { label: 'B 改名' })
  assert.equal(updated[0].field.label, 'A')
  assert.equal(updated[1].field.label, 'B 改名')
  const missing = updateFieldDraft(drafts, 'uid-missing', { label: 'X' })
  assert.deepEqual(missing.map(item => item.field.label), ['A', 'B'])
})

test('switching away from select drops options, switching into select re-parses the text', () => {
  const drafts = toFieldDrafts([
    { key: 'size', apiName: 'size', label: '尺寸', type: 'select', options: [{ value: '1024x1024', label: '方形' }] },
  ], uid)
  const toText = updateFieldDraft(drafts, 'uid-7', { type: 'text' })
  assert.equal(toText[0].field.options, undefined)
  assert.equal(toText[0].optionsText, '')
  const backToSelect = updateFieldDraft(drafts, 'uid-7', { type: 'select' })
  assert.deepEqual(backToSelect[0].field.options, [{ value: '1024x1024', label: '方形' }])
})

test('add parameter reuses no key and keeps labels meaningful', () => {
  let drafts = toFieldDrafts([{ key: 'param1', apiName: 'a', label: '参数 1', type: 'text' }, { key: 'param3', apiName: 'b', label: '参数 3', type: 'text' }], uid)
  assert.equal(nextParameterKey(drafts), 'param2')
  drafts = addFieldDraft(drafts, uid)
  assert.deepEqual(fromFieldDrafts(drafts).map(field => field.key), ['param1', 'param3', 'param2'])
  assert.equal(drafts[2].field.label, '参数 2')
  assert.equal(duplicateFieldKeys(drafts).length, 0)
  assert.deepEqual(duplicateFieldKeys(addFieldDraft([...drafts, { uid: 'x', field: { ...drafts[2].field }, optionsText: '' }], uid)), ['param2'])
})

test('option parsing handles labels, bare values and non-numeric input', () => {
  assert.deepEqual(parseOptionsText('1024x1024=方形 1:1\n\n 1344x768 \n', 'size'), [
    { value: '1024x1024', label: '方形 1:1' },
    { value: '1344x768', label: '1344x768' },
  ])
  assert.deepEqual(parseOptionsText('1=第一\n2=第二', 'integer'), [{ value: 1, label: '第一' }, { value: 2, label: '第二' }])
  // A number-typed option with unparsable text keeps the raw value instead of NaN.
  const mixed = parseOptionsText('high=高\n2=第二', 'number')
  assert.deepEqual(mixed, [{ value: 'high', label: '高' }, { value: 2, label: '第二' }])
  assert.deepEqual(parseOptionsText('true=开\nfalse=关', 'boolean'), [{ value: true, label: '开' }, { value: false, label: '关' }])
  assert.equal(optionsToText([{ value: 'a', label: '甲' }]), 'a=甲')
})

test('preference patch only contains fields the user actually changed', () => {
  const saved = preferencesFromSettings(settings())
  assert.deepEqual(preferencesPatch(saved, saved), {})
  assert.equal(preferencesDirty(saved, saved), false)

  // Exactly what "设为默认" sends: one field, no stale preferences.
  const setDefault = preferencesPatch(saved, { ...saved, defaultModelId: 'm1' })
  assert.deepEqual(setDefault, {})

  const directoryOnly = preferencesPatch(saved, { ...saved, imageDirectory: '  /data/next  ' }, { moveImages: true })
  assert.deepEqual(directoryOnly, { imageDirectory: '/data/next', moveImages: true })
  const sameDirectory = preferencesPatch(saved, { ...saved, imageDirectory: '/data/images ' }, { moveImages: true })
  assert.deepEqual(sameDirectory, {})

  const clearDefault = preferencesPatch(saved, { ...saved, defaultModelId: '' })
  assert.deepEqual(clearDefault, { defaultModelId: null })
  const autonomyOnly = preferencesPatch(saved, { ...saved, autonomy: 'always' })
  assert.deepEqual(autonomyOnly, { autonomy: 'always' })
  assert.equal(preferencesDirty(saved, { ...saved, autonomy: 'always' }), true)
})

test('preference signature changes only when the persisted prefs change', () => {
  const base = preferencesSignature(settings())
  assert.equal(preferencesSignature({ ...settings() }), base)
  assert.notEqual(preferencesSignature({ ...settings(), autonomy: 'never' }), base)
  assert.notEqual(preferencesSignature({ ...settings(), defaultModelId: undefined }), base)
})

test('default model dropdown mirrors the host rule: enabled model under enabled provider', () => {
  const catalog = defaultModelCatalog(settings())
  assert.deepEqual(catalog.eligible.map(choice => choice.id), ['m1'])
  assert.deepEqual(catalog.ineligible.map(choice => choice.id), ['m2', 'm3', 'm4'])
  const reasons = Object.fromEntries(catalog.ineligible.map(choice => [choice.id, choice.blockedReason]))
  assert.match(reasons.m2, /模型已停用/)
  assert.match(reasons.m3, /供应商“停用供应商”已停用/)
  assert.match(reasons.m4, /供应商已不存在/)

  assert.equal(defaultModelEligible(settings(), 'm1'), true)
  assert.equal(defaultModelEligible(settings(), 'm2'), false)
  assert.equal(defaultModelEligible(settings(), 'm3'), false)
  assert.equal(defaultModelEligible(settings(), ''), false)
  assert.equal(defaultModelEligible(settings(), undefined), false)

  assert.equal(blockedDefaultReason(settings(), 'm1'), undefined)
  assert.match(blockedDefaultReason(settings(), 'm3'), /停用/)
  assert.equal(blockedDefaultReason(settings(), undefined), undefined)
})

test('provider deletion message states the cascade', () => {
  assert.match(providerDeleteMessage('我的供应商', 2), /级联删除/)
  assert.doesNotMatch(providerDeleteMessage('空供应商', 0), /级联删除/)
})

test('switching nodes asks only when a different node would discard edits', () => {
  // A clean form never nags, and re-clicking the selected node keeps its draft.
  assert.equal(shouldConfirmSwitch('provider-p1', 'provider-p2', false), false)
  assert.equal(shouldConfirmSwitch('provider-p1', 'provider-p1', true), false)
  // Leaving a dirty editor drops provider/model drafts and JSON templates without warning.
  assert.equal(shouldConfirmSwitch('provider-p1', 'model-m1', true), true)
  assert.equal(shouldConfirmSwitch('model-m1', 'new-model-p1', true), true)
  assert.equal(shouldConfirmSwitch('new-provider', 'provider-p1', true), true)
})

test('generated uids are unique and prefixed', () => {
  const seen = new Set()
  for (let index = 0; index < 50; index += 1) {
    const value = createUid('field')
    assert.match(value, /^field-/)
    assert.equal(seen.has(value), false)
    seen.add(value)
  }
})