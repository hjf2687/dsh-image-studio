import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

/**
 * Native top-layer dialog: showModal() makes everything outside it inert and
 * hidden from assistive technology while retaining its built-in focus trap.
 * The dialog deliberately remains a descendant of the app root; marking that
 * ancestor inert would disable the dialog itself. No portal dependency needed.
 */
export function ModalLayer({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => { if (typeof dialog.close === 'function') dialog.close() }
  }, [])
  return <dialog ref={ref} className="ims-modal-layer" onCancel={event => event.preventDefault()}>{children}</dialog>
}
