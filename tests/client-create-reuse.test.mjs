import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addReference,
  defaultsForModel,
  filterParamsForModel,
  missingRequiredFields,
  planReuse,
  referenceCapacity,
  referenceLimitText,
  referencedGalleryIds,
  resolveModel,
  sanitizeReferences,
  supportsReferences,
  validateModelParams,
  validateReferenceDraft,
} from '../src/client/create-reuse.ts'

const model = (id, overrides = {}) => ({
  id,
  providerId: 'p1',
  name: `模型 ${id}`,
  remoteName: id,
  enabled: true,
  fields: [
    { key: 'size', apiName: 'size', label: '尺寸', type: 'select', options: [{ label: '1024', value: '1024x1024' }, { label: '512', value: '512x512' }] },
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', min: 1, max: 50, defaultValue: 20 },
    { key: 'quality', apiName: 'quality', label: '质量', type: 'text' },
    { key: 'seed', apiName: 'seed', label: '种子', type: 'number' },
  ],
  reference: { mode: 'data-url', multiple: false },
  ...overrides,
})

const gallery = (overrides = {}) => ({
  id: 'g1',
  fileName: 'g1.png',
  mediaType: 'image/png',
  bytes: 100,
  prompt: '一只猫',
  params: { size: '1024x1024', steps: 30, quality: 'high', alien: 'x' },
  source: 'studio',
  modelId: 'm1',
  modelName: '模型 m1',
  createdAt: 1,
  url: '/media/g1.png',
  thumbnailUrl: '/media-thumbnail/g1.jpg', thumbnailWidth: 480, thumbnailHeight: 480,
  ...overrides,
})

test('parameter validation matches Host constraints before generation', () => {
  const target = model('m1', { fields: [
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', required: true, min: 1, max: 50, step: 2 },
    { key: 'seed', apiName: 'seed', label: '种子', type: 'integer' },
    { key: 'scale', apiName: 'scale', label: '比例', type: 'number', min: -2, max: 2, step: 0.5 },
    { key: 'quality', apiName: 'quality', label: '质量', type: 'text', required: true },
  ] })
  assert.deepEqual(validateModelParams(target, { steps: 23, quality: 'high' }), [])
  assert.deepEqual(validateModelParams(target, { steps: 20, quality: 'high' }).map(issue => issue.key), ['steps'])
  assert.deepEqual(validateModelParams(target, { steps: 1.5, quality: 'high' }).map(issue => issue.key), ['steps'])
  assert.deepEqual(validateModelParams(target, { steps: 23, seed: Number.MAX_SAFE_INTEGER + 1, quality: 'high' }).map(issue => issue.key), ['seed'])
  assert.deepEqual(validateModelParams(target, { steps: 23, scale: 0.3, quality: 'high' }).map(issue => issue.key), ['scale'])
  assert.deepEqual(validateModelParams(target, { steps: 23, scale: -0.5, quality: 'high' }), [])
  assert.deepEqual(validateModelParams(target, { steps: 23, quality: '   ' }).map(issue => issue.key), ['quality'])
  const flags = model('m1', { fields: [
    { key: 'flag', apiName: 'flag', label: '开关', type: 'boolean', defaultValue: false },
    { key: 'note', apiName: 'note', label: '备注', type: 'text' },
  ] })
  assert.deepEqual(validateModelParams(flags, {}), [])
  assert.deepEqual(validateModelParams(flags, { flag: true, note: '   ' }), [])
  const selects = model('m1', { fields: [
    { key: 'level', apiName: 'level', label: '等级', type: 'select', options: [{ value: 2, label: '二' }] },
    { key: 'mode', apiName: 'mode', label: '模式', type: 'select', options: [{ value: false, label: '关' }, { value: true, label: '开' }] },
  ] })
  assert.deepEqual(validateModelParams(selects, { level: 2, mode: false }), [])
  assert.deepEqual(validateModelParams(selects, { level: 3, mode: false }).map(issue => issue.key), ['level'])
})

test('reference capacity follows the model reference config', () => {
  assert.equal(referenceCapacity(model('m1')), 1)
  assert.equal(referenceCapacity(model('m1', { reference: { mode: 'multipart', multiple: true } })), 16)
  assert.equal(referenceCapacity(model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 4 } })), 4)
  // A reserved maxImages of 0 must not be overridden by `multiple`.
  assert.equal(referenceCapacity(model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 0 } })), 0)
  assert.equal(referenceCapacity(model('m1', { reference: { mode: 'none', multiple: true, maxImages: 4 } })), 0)
  assert.equal(referenceCapacity(undefined), 0)
  assert.equal(supportsReferences(model('m1')), true)
  assert.equal(supportsReferences(model('m1', { reference: { mode: 'none' } })), false)
  assert.equal(referenceLimitText(1), '此模型只接受一张参考图')
  assert.equal(referenceLimitText(3), '参考图最多 3 张')
  assert.equal(referenceLimitText(0), '此模型不支持参考图')
})

test('parameters are filtered to the target model fields and value constraints', () => {
  const target = model('m2', { fields: [
    { key: 'size', apiName: 'size', label: '尺寸', type: 'select', options: [{ label: '512', value: '512x512' }] },
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', min: 1, max: 50 },
    { key: 'seed', apiName: 'seed', label: '种子', type: 'number', min: 0, max: 10 },
  ] })
  const filtered = filterParamsForModel(target, { size: '1024x1024', steps: 99, seed: 5, quality: 'high' })
  // Foreign key belongs to the other model: dropped, never forwarded.
  assert.deepEqual(filtered.removedFields, ['quality'])
  // `size` value is not one of the target's options; `steps` is out of range.
  assert.deepEqual(filtered.droppedValues.sort(), ['size', 'steps'])
  assert.deepEqual(filtered.params, { seed: 5 })
})

test('parameter coercion keeps integers integral and strings unstringified', () => {
  const target = model('m2', { fields: [
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', min: 1, max: 50 },
    { key: 'seed', apiName: 'seed', label: '种子', type: 'number' },
    { key: 'flag', apiName: 'flag', label: '开关', type: 'boolean' },
    { key: 'quality', apiName: 'quality', label: '质量', type: 'text' },
    { key: 'size', apiName: 'size', label: '尺寸', type: 'size' },
  ] })
  assert.deepEqual(filterParamsForModel(target, { steps: 12.5 }).droppedValues, ['steps'])
  assert.deepEqual(filterParamsForModel(target, { steps: '12' }).params, { steps: 12 })
  assert.deepEqual(filterParamsForModel(target, { seed: 0.25 }).params, { seed: 0.25 })
  assert.deepEqual(filterParamsForModel(target, { flag: 'true' }).droppedValues, ['flag'])
  assert.deepEqual(filterParamsForModel(target, { quality: 5 }).droppedValues, ['quality'])
  assert.deepEqual(filterParamsForModel(target, { size: '1024x1024' }).params, { size: '1024x1024' })
})

test('reuse as reference keeps the draft model and resets foreign parameters', () => {
  const models = [model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 3 } }), model('m2', { reference: { mode: 'data-url' } })]
  // The image came from m1, but the draft is on m2: switching to m1 just to use it
  // as a reference would silently change the user's model, so stay on m2.
  const plan = planReuse({
    models,
    image: gallery(),
    asReference: true,
    currentModelId: 'm2',
    currentParams: { size: '512x512', steps: 10, quality: 'high' },
    currentReferences: [],
    defaultModelId: 'm2',
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.modelId, 'm2')
  assert.deepEqual(plan.reference.input, { type: 'gallery', id: 'g1' })
  assert.equal(plan.reference.url, '/media-thumbnail/g1.jpg')
  assert.deepEqual(plan.references, [plan.reference])
  // Same model: the user's own parameters survive.
  assert.deepEqual(plan.params, { size: '512x512', steps: 10, quality: 'high' })
})

test('reuse as reference resets parameters when the draft model is not set yet', () => {
  const models = [model('m2')]
  const plan = planReuse({
    models,
    image: gallery(),
    asReference: true,
    currentModelId: undefined,
    currentParams: { size: '1024x1024', steps: 30, quality: 'high' },
    currentReferences: [],
    defaultModelId: 'm2',
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.paramsReset, true)
  assert.deepEqual(plan.params, { steps: 20 })
})

test('reuse as reference refuses models without reference support or free slots', () => {
  const noRefs = planReuse({
    models: [model('m1', { reference: { mode: 'none' } })],
    image: gallery(),
    asReference: true,
    currentModelId: 'm1',
    currentParams: {},
    currentReferences: [],
  })
  assert.equal(noRefs.ok, false)
  assert.match(noRefs.error, /不支持参考图/)

  const full = planReuse({
    models: [model('m1')],
    image: gallery(),
    asReference: true,
    currentModelId: 'm1',
    currentParams: {},
    currentReferences: [{ input: { type: 'gallery', id: 'other' }, name: 'other.png' }],
  })
  assert.equal(full.ok, false)
  assert.match(full.error, /只接受一张/)
})

test('reuse as prompt restores the stored model and filters its parameters', () => {
  const models = [model('m1'), model('m2')]
  const plan = planReuse({
    models,
    image: gallery(),
    asReference: false,
    currentModelId: 'm2',
    currentParams: {},
    currentReferences: [],
    defaultModelId: 'm2',
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.modelId, 'm1')
  assert.equal(plan.prompt, '一只猫')
  // `alien` is not a field of m1 and must not be restored.
  assert.deepEqual(plan.params, { size: '1024x1024', steps: 30, quality: 'high' })
  assert.equal(Object.hasOwn(plan.params, 'alien'), false)
})

test('reuse as prompt falls back to the default model when the original is gone', () => {
  const plan = planReuse({
    models: [model('m2', { fields: [] })],
    image: gallery({ modelId: 'removed-model' }),
    asReference: false,
    currentParams: {},
    currentReferences: [],
    defaultModelId: 'm2',
  })
  assert.equal(plan.ok, true)
  assert.equal(plan.modelId, 'm2')
  assert.match(plan.note, /回退到/)
})

test('reuse fails cleanly when no enabled model exists', () => {
  const plan = planReuse({ models: [], image: gallery(), asReference: true, currentParams: {}, currentReferences: [] })
  assert.equal(plan.ok, false)
  assert.match(plan.error, /没有可用的生图模型/)
})

test('reference list de-duplicates and trims to capacity', () => {
  const single = model('m1')
  const first = { input: { type: 'gallery', id: 'a' }, name: 'a.png' }
  const second = { input: { type: 'gallery', id: 'b' }, name: 'b.png' }
  assert.deepEqual(sanitizeReferences(single, [first, first]), [first])
  assert.deepEqual(sanitizeReferences(single, [first, second]), [first])
  assert.deepEqual(sanitizeReferences(model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 2 } }), [first, second]), [first, second])
  assert.deepEqual(sanitizeReferences(model('m1', { reference: { mode: 'none' } }), [first]), [])
})

test('adding a reference respects capacity from the live list', () => {
  const multi = model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 2 } })
  const first = { input: { type: 'gallery', id: 'a' }, name: 'a.png' }
  const second = { input: { type: 'gallery', id: 'b' }, name: 'b.png' }
  const third = { input: { type: 'gallery', id: 'c' }, name: 'c.png' }
  assert.equal(addReference(multi, [first], second).references.length, 2)
  // The third add must fail even when a stale length was checked earlier.
  const overflow = addReference(multi, [first, second], third)
  assert.equal(overflow.error, '参考图最多 2 张')
  assert.equal(overflow.references.length, 2)
  // Re-adding an existing reference is a no-op, not an error.
  const duplicate = addReference(multi, [first], first)
  assert.equal(duplicate.error, undefined)
  assert.equal(duplicate.added, false)
  assert.equal(duplicate.references.length, 1)
  const unsupported = addReference(model('m1', { reference: { mode: 'none' } }), [], first)
  assert.match(unsupported.error, /不支持参考图/)
})

test('uploaded references de-duplicate by content and are supported', () => {
  const multi = model('m1', { reference: { mode: 'multipart', multiple: true, maxImages: 4 } })
  const upload = name => ({ input: { type: 'upload', name, mediaType: 'image/png', data: `data-${name}` }, name })
  assert.equal(addReference(multi, [upload('a.png')], upload('a.png')).references.length, 1)
  assert.equal(addReference(multi, [upload('a.png')], upload('b.png')).references.length, 2)
})

test('generation pre-checks report the first missing required field', () => {
  const target = model('m1', { fields: [
    { key: 'size', apiName: 'size', label: '尺寸', type: 'text', required: true },
    { key: 'steps', apiName: 'steps', label: '步数', type: 'integer', required: true, defaultValue: 20 },
  ] })
  assert.deepEqual(missingRequiredFields(target, {}), ['尺寸'])
  assert.deepEqual(missingRequiredFields(target, { size: '1024x1024' }), [])
  assert.deepEqual(missingRequiredFields(target, { size: '   ' }), ['尺寸'])
  assert.deepEqual(missingRequiredFields(target, { size: '' }), ['尺寸'])
})

test('reference validation blocks unsupported and overflowing drafts', () => {
  const multi = model('m1', { reference: { mode: 'data-url', multiple: true, maxImages: 2 } })
  const ref = id => ({ input: { type: 'gallery', id } })
  assert.equal(validateReferenceDraft(multi, []), '')
  assert.match(validateReferenceDraft(model('m1', { reference: { mode: 'none' } }), [ref('a')]), /不支持参考图/)
  assert.match(validateReferenceDraft(multi, [ref('a'), ref('b'), ref('c')]), /最多 2 张/)
  assert.equal(validateReferenceDraft(multi, [ref('a')]), '')
})

test('referenced gallery ids feed the picker selection state', () => {
  const ids = referencedGalleryIds([
    { input: { type: 'gallery', id: 'a' }, name: 'a' },
    { input: { type: 'upload', name: 'b.png', mediaType: 'image/png', data: 'x' }, name: 'b.png' },
    { input: { type: 'gallery', id: 'c' }, name: 'c' },
  ])
  assert.deepEqual([...ids], ['a', 'c'])
})

test('model resolution prefers the draft, then the default, then the first', () => {
  const models = [model('m1'), model('m2'), model('m3')]
  assert.equal(resolveModel(models, 'm2', 'm3').id, 'm2')
  assert.equal(resolveModel(models, 'gone', 'm3').id, 'm3')
  assert.equal(resolveModel(models, undefined, undefined).id, 'm1')
  assert.equal(resolveModel([], 'm1'), undefined)
  assert.deepEqual(defaultsForModel(model('m1')), { steps: 20 })
})
