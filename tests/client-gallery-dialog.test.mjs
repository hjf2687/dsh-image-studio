import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  FOCUSABLE_SELECTOR,
  collectFocusable,
  createFocusRestorer,
  dialogLabelId,
  handleModalKey,
  isTrapVisible,
  nextFocusIndex,
  trapAllowsKey,
} from '../src/client/gallery-dialog.ts'

function trapHost(count) {
  const items = Array.from({ length: count }, (_, index) => ({ index, focus() { calls.push(index) } }))
  const calls = []
  return { host: { querySelectorAll: selector => { assert.equal(selector, FOCUSABLE_SELECTOR); return items } }, items, calls }
}

/** A host whose layout boxes can be toggled, like a dialog in a `hidden` tab. */
function layoutHost(count, { rects = 1, hidden = false, connected = true } = {}) {
  const items = Array.from({ length: count }, (_, index) => ({ index, focus() { calls.push(index) } }))
  const calls = []
  const state = { rects, hidden, connected }
  const host = {
    get hidden() { return state.hidden },
    get isConnected() { return state.connected },
    getClientRects: () => ({ length: state.rects }),
    querySelectorAll: () => items,
  }
  return { host, items, calls, state }
}

test('focusable selector skips disabled and hidden controls', () => {
  assert.match(FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/)
  assert.match(FOCUSABLE_SELECTOR, /input:not\(\[disabled\]\)/)
  assert.match(FOCUSABLE_SELECTOR, /a\[href\]/)
  assert.match(FOCUSABLE_SELECTOR, /video\[controls\]/)
  assert.doesNotMatch(FOCUSABLE_SELECTOR, /\*/)
})

test('collectFocusable tolerates a missing host and a broken selector', () => {
  assert.deepEqual(collectFocusable(null), [])
  assert.deepEqual(collectFocusable(undefined), [])
  assert.deepEqual(collectFocusable({ querySelectorAll: () => { throw new Error('detached') } }), [])
})

test('tab cycles forwards and wraps at the end', () => {
  assert.equal(nextFocusIndex(3, 0, false), 1)
  assert.equal(nextFocusIndex(3, 1, false), 2)
  // Wrapping keeps focus inside the dialog instead of escaping to the page.
  assert.equal(nextFocusIndex(3, 2, false), 0)
  // Shift+Tab cycles backwards and wraps at the start.
  assert.equal(nextFocusIndex(3, 0, true), 2)
  assert.equal(nextFocusIndex(3, 2, true), 1)
  // Focus on the container itself (index -1) enters at either end.
  assert.equal(nextFocusIndex(3, -1, false), 0)
  assert.equal(nextFocusIndex(3, -1, true), 2)
  assert.equal(nextFocusIndex(0, 0, false), -1)
})

test('Tab moves focus inside the dialog', () => {
  const { host, calls } = trapHost(3)
  const consumed = handleModalKey({ key: 'Tab', shiftKey: false, preventDefault() {} }, { onClose: () => { throw new Error('must not close') }, host, active: null })
  assert.equal(consumed, true)
  assert.deepEqual(calls, [0])
})

test('Escape closes unless a destructive step blocks it', () => {
  let closed = 0
  const prevent = { preventDefault() {} }
  assert.equal(handleModalKey({ key: 'Escape', ...prevent }, { onClose: () => { closed += 1 }, host: null, active: null }), true)
  assert.equal(closed, 1)
  // While deleting, Escape is swallowed: the delete may already have succeeded.
  assert.equal(handleModalKey({ key: 'Escape', ...prevent }, { onClose: () => { closed += 1 }, host: null, active: null, blocked: true }), true)
  assert.equal(closed, 1)
})

test('other keys are left alone', () => {
  const { host } = trapHost(2)
  let prevented = 0
  const event = { key: 'a', preventDefault: () => { prevented += 1 } }
  assert.equal(handleModalKey(event, { onClose: () => { throw new Error('must not close') }, host, active: null }), false)
  // Typing inside the dialog must not be swallowed by the window-level listener.
  assert.equal(prevented, 0)
})

test('only Escape and Tab call preventDefault', () => {
  const { host } = trapHost(2)
  let prevented = 0
  const guard = { preventDefault: () => { prevented += 1 } }
  handleModalKey({ key: 'Escape', ...guard }, { onClose: () => {}, host, active: null })
  assert.equal(prevented, 1)
  handleModalKey({ key: 'Tab', ...guard }, { onClose: () => {}, host, active: null })
  assert.equal(prevented, 2)
  handleModalKey({ key: 'Enter', ...guard }, { onClose: () => {}, host, active: null })
  assert.equal(prevented, 2)
})

test('focus returns to the opener after the dialog closes', () => {
  const restorer = createFocusRestorer()
  let focused = 0
  restorer.capture({ focus: () => { focused += 1 } })
  restorer.restore()
  assert.equal(focused, 1)
  // A second restore is a no-op (the opener may have unmounted).
  restorer.restore()
  assert.equal(focused, 1)
  // A missing opener must not throw.
  const empty = createFocusRestorer()
  empty.capture(null)
  empty.restore()
})

test('dialog label ids stay unique per image', () => {
  assert.equal(dialogLabelId('ims-detail', 'abc-123'), 'ims-detail-abc-123')
  // Path-ish ids are sanitized so they stay valid id attributes.
  assert.equal(dialogLabelId('ims-picker', 'a/b c'), 'ims-picker-a-b-c')
})

test('visibility is decided from live layout, not from being mounted', () => {
  // Every studio page stays mounted; the inactive ones are `hidden`, so a dialog
  // in a background tab still exists in the tree with its listener attached.
  assert.equal(isTrapVisible(layoutHost(3, { rects: 1 }).host), true)
  assert.equal(isTrapVisible(layoutHost(3, { rects: 0 }).host), false, 'display:none has no client rects')
  assert.equal(isTrapVisible(layoutHost(3, { hidden: true }).host), false)
  assert.equal(isTrapVisible(layoutHost(3, { connected: false }).host), false)
  assert.equal(isTrapVisible(null), false)
  // A host without a layout API is treated as visible (test doubles, pre-layout).
  const { host } = trapHost(2)
  assert.equal(isTrapVisible(host), true)
  // An explicit flag always wins over measurement.
  assert.equal(trapAllowsKey(layoutHost(3, { rects: 0 }).host, true), true)
  assert.equal(trapAllowsKey(layoutHost(3, { rects: 1 }).host, false), false)
  // No host at all must not disable the trap: that is the pre-attach frame.
  assert.equal(trapAllowsKey(null, undefined), true)
})

test('a dialog in a hidden tab consumes no keys at all', () => {
  const { host, calls } = layoutHost(3, { rects: 0 })
  let closed = 0
  let prevented = 0
  const event = { key: 'Tab', shiftKey: false, preventDefault: () => { prevented += 1 } }
  // Tab: no preventDefault, no focus move.
  assert.equal(handleModalKey(event, { onClose: () => { closed += 1 }, host, active: null }), false)
  assert.equal(prevented, 0)
  assert.deepEqual(calls, [])
  // Escape: no close, no preventDefault.
  const escape = { key: 'Escape', preventDefault: () => { prevented += 1 } }
  assert.equal(handleModalKey(escape, { onClose: () => { closed += 1 }, host, active: null }), false)
  assert.equal(closed, 0)
  assert.equal(prevented, 0)
})

test('a dialog that becomes visible again resumes trapping', () => {
  const { host, calls, state } = layoutHost(2, { rects: 0 })
  const event = () => ({ key: 'Tab', shiftKey: false, preventDefault: () => {} })
  assert.equal(handleModalKey(event(), { onClose: () => {}, host, active: null }), false)
  assert.deepEqual(calls, [])
  // The tab switches back: the same host now reports a box and the trap works.
  state.rects = 1
  assert.equal(handleModalKey(event(), { onClose: () => {}, host, active: null }), true)
  assert.deepEqual(calls, [0])
})

test('an explicit visible flag overrides measurement', () => {
  const { host, calls } = layoutHost(2, { rects: 1 })
  assert.equal(handleModalKey({ key: 'Tab', preventDefault() {} }, { onClose: () => {}, host, active: null, visible: false }), false)
  assert.deepEqual(calls, [])
  assert.equal(handleModalKey({ key: 'Tab', preventDefault() {} }, { onClose: () => {}, host, active: null, visible: true }), true)
  assert.deepEqual(calls, [0])
})
