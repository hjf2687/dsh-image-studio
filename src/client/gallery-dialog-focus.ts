import type { RefObject } from 'react'
import { useEffect, useRef } from 'react'
import { createFocusRestorer, handleModalKey, isTrapVisible } from './gallery-dialog.ts'

/**
 * Wire one modal dialog to the keyboard rules in `gallery-dialog.ts`:
 * focus moves into the dialog on open, Tab/Shift+Tab cycle inside it, Escape
 * closes (unless a destructive confirm step blocks it), and focus returns to the
 * control that opened the dialog.
 *
 * The effect runs once per open/close transition only. `onClose` and `blocked`
 * are read through refs, so pressing "确定删除" (which flips `blocked`) must not
 * re-capture the opener — by then `document.activeElement` is already inside the
 * dialog, and closing would try to restore focus to a stale, unmounted node.
 *
 * All three studio pages stay mounted and the inactive ones are `hidden`, so this
 * window-level listener outlives the tab being on screen. Every key is therefore
 * re-checked against the dialog's live layout: while the owning tab is hidden the
 * trap consumes nothing, otherwise it would swallow Tab/Escape for a page the
 * user cannot see and refuse to let focus leave.
 */
export function useDialogFocus(
  open: boolean,
  containerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
  options: { blocked?: boolean; initialFocus?: RefObject<HTMLElement | null> | null; visible?: boolean; nativeModal?: boolean } = {},
): void {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const blockedRef = useRef(Boolean(options.blocked))
  blockedRef.current = Boolean(options.blocked)
  const visibleRef = useRef(true)
  visibleRef.current = Boolean(options.visible ?? true)
  const initialFocus = options.initialFocus ?? null
  const nativeModal = Boolean(options.nativeModal)

  useEffect(() => {
    if (!open) return
    const restore = createFocusRestorer()
    if (!nativeModal) restore.capture(typeof document === 'undefined' ? null : document.activeElement as HTMLElement | null)
    const host = containerRef.current
    host?.setAttribute('tabindex', '-1')
    // A hidden dialog must not steal focus into an invisible subtree.
    if (visibleRef.current && isTrapVisible(host)) {
      const target = initialFocus?.current
        ?? host?.querySelector<HTMLElement>('[data-autofocus]')
        ?? host?.querySelector<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])')
        ?? null
      try { target?.focus() } catch { /* Detached node. */ }
      try { if (!host?.contains(document.activeElement)) host?.focus() } catch { /* Detached node. */ }
    }
    const keepFocusInside = (event: FocusEvent) => {
      if (!visibleRef.current || !containerRef.current) return
      const target = event.target as Node | null
      if (target && containerRef.current.contains(target)) return
      const first = containerRef.current.querySelector<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
      try { (first ?? containerRef.current).focus() } catch { /* Detached node. */ }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      handleModalKey(event, {
        onClose: () => onCloseRef.current(),
        // Read the element at event time: `getClientRects()` answers the live
        // question "is this dialog on screen right now?".
        host: containerRef.current,
        active: typeof document === 'undefined' ? null : document.activeElement,
        blocked: blockedRef.current,
        visible: visibleRef.current && isTrapVisible(containerRef.current),
      })
    }
    window.addEventListener('keydown', onKeyDown, true)
    if (!nativeModal) document.addEventListener('focusin', keepFocusInside)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      if (!nativeModal) document.removeEventListener('focusin', keepFocusInside)
      // Only hand focus back when the trigger is still on screen; restoring focus
      // into a hidden tab would move the caret somewhere invisible.
      if (!nativeModal && visibleRef.current) restore.restore()
    }
    // `initialFocus` is intentionally read through the closure captured on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, containerRef])
}
