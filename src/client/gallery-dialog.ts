/**
 * Focus handling shared by the gallery detail drawer and the create page's
 * gallery picker. The React free part lives here so the keyboard rules can be
 * tested without a DOM: wrap-around Tab cycling, Escape-to-close priority, and
 * restoring focus to the control that opened the dialog.
 */

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'video[controls]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export interface FocusableLike { focus: () => void }
export interface TrapHostLike {
  querySelectorAll: (selector: string) => ArrayLike<FocusableLike>
}

/** Extra shape used to decide whether the dialog is actually on screen. */
export interface VisiblyHostLike extends TrapHostLike {
  getClientRects?: () => ArrayLike<unknown>
  hidden?: boolean
  isConnected?: boolean
}

/**
 * Is the dialog really rendered right now?
 *
 * The three studio pages all stay mounted and the inactive ones are `hidden`
 * (`display:none`), so a dialog inside a background tab is still in the React
 * tree with its window-level keydown listener attached. Without this check that
 * listener keeps swallowing Tab and Escape for a page the user cannot see.
 *
 * `getClientRects()` returns an empty list for an element that is display:none,
 * inside a hidden ancestor, or detached — exactly the three hidden cases.
 * A host with no layout API at all (a test double without one) is treated as
 * visible so the trap keeps its original behaviour there.
 */
export function isTrapVisible(host: VisiblyHostLike | null | undefined): boolean {
  if (!host) return false
  if (host.hidden) return false
  if (host.isConnected === false) return false
  const measure = host.getClientRects
  if (typeof measure !== 'function') return true
  try {
    return measure.call(host).length > 0
  } catch {
    return false
  }
}

export function collectFocusable(host: TrapHostLike | null | undefined): FocusableLike[] {
  if (!host) return []
  try {
    return Array.from(host.querySelectorAll(FOCUSABLE_SELECTOR))
  } catch {
    return []
  }
}

/**
 * Index to move to on Tab/Shift+Tab inside a trap, or -1 when there is nothing
 * focusable. `current` is -1 when focus is on the dialog container itself.
 */
export function nextFocusIndex(length: number, current: number, shift: boolean): number {
  if (length <= 0) return -1
  if (current < 0 || current >= length) return shift ? length - 1 : 0
  return shift ? (current - 1 + length) % length : (current + 1) % length
}

/**
 * Whether the modal trap may consume a key right now.
 * - An explicit `visible` flag wins.
 * - Otherwise it is derived from the host element's layout, evaluated at event
 *   time so a dialog that became hidden mid-flight stops intercepting.
 * - A missing host does not block the trap: that only happens before the first
 *   layout pass or with a test double that has no element.
 */
export function trapAllowsKey(host: VisiblyHostLike | null | undefined, visible?: boolean): boolean {
  if (visible !== undefined) return visible
  if (!host) return true
  return isTrapVisible(host)
}

/**
 * Handles one keydown inside a modal. Returns whether the event was consumed.
 * Escape closes; Tab cycles and never escapes the dialog. Every other key must
 * pass through untouched — the listener is captured on `window`, so calling
 * preventDefault unconditionally would swallow typing in the dialog's inputs.
 *
 * A dialog that is not actually on screen (its tab is `hidden`) consumes
 * nothing at all: no preventDefault, no close, no focus move.
 *
 * `blocked` keeps a destructive confirm step from being dismissed by Escape.
 */
export function handleModalKey(
  event: { key: string; shiftKey?: boolean; preventDefault?: () => void },
  options: { onClose: () => void; host: VisiblyHostLike | null | undefined; active: unknown; blocked?: boolean; visible?: boolean },
): boolean {
  if (!trapAllowsKey(options.host, options.visible)) return false
  if (event.key === 'Escape') {
    event.preventDefault?.()
    if (options.blocked) return true
    options.onClose()
    return true
  }
  if (event.key !== 'Tab') return false
  event.preventDefault?.()
  const items = collectFocusable(options.host)
  const index = items.findIndex(item => item === options.active)
  const target = nextFocusIndex(items.length, index, Boolean(event.shiftKey))
  const next = target >= 0 ? items[target] : undefined
  if (next) next.focus()
  return true
}

export interface FocusRestorer {
  restore: () => void
  capture: (element: FocusableLike | null | undefined) => void
}

/**
 * Remembers the element that opened the dialog. `document.activeElement` is read
 * by the caller when it opens, because by the time an effect runs focus may
 * already have moved into the dialog.
 */
export function createFocusRestorer(): FocusRestorer {
  let previous: FocusableLike | null | undefined
  return {
    capture(element) { previous = element ?? null },
    restore() {
      const target = previous
      previous = null
      try { target?.focus() } catch { /* The opener may have unmounted. */ }
    },
  }
}

/** Dialog ids must be unique when two dialogs can be mounted at once. */
export function dialogLabelId(prefix: string, id: string): string {
  return `${prefix}-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}
