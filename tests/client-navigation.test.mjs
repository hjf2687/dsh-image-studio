import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDraftDirty, navigationWarning } from '../src/client/navigation.ts'

const draft = (overrides = {}) => ({ modelId: 'm1', prompt: '', params: { steps: 20 }, references: [], ...overrides })

test('leave protection prioritizes generation, then dirty drafts', () => {
  assert.equal(navigationWarning({ dirty: false, generating: false }), '')
  assert.match(navigationWarning({ dirty: true, generating: false }), /未保存的修改/)
  assert.match(navigationWarning({ dirty: true, generating: true }), /仍在生成中/)
})

test('dirty drafts include prompt, references, model, and changed parameters', () => {
  assert.equal(createDraftDirty(draft(), { steps: 20 }, 'm1'), false)
  assert.equal(createDraftDirty(draft({ params: {} }), { steps: 20 }, 'm1'), false, 'unset means model default')
  assert.equal(createDraftDirty(draft({ prompt: 'cat' }), { steps: 20 }, 'm1'), true)
  assert.equal(createDraftDirty(draft({ params: { steps: 21 } }), { steps: 20 }, 'm1'), true)
  assert.equal(createDraftDirty(draft({ modelId: 'm2' }), { steps: 20 }, 'm1'), true)
  assert.equal(createDraftDirty(draft({ references: [{ input: { type: 'gallery', id: 'g' }, name: 'g.png' }] }), {}, 'm1'), true)
})

