import { useRef, type ReactNode } from 'react'
import { useT } from '../i18n'
import { usePresence } from '../lib/motion'
import { Popover } from './Popover'

// Inline popover for delete confirmation, used instead of window.confirm.
// Wraps the trigger element (children) and shows a confirm/cancel popover next to it while open, over
// everything: in a scrolling list the last row's question is in view too.
export function ConfirmPopover({
  open,
  onCancel,
  onConfirm,
  message,
  confirmLabel,
  align = 'end',
  children,
}: {
  open: boolean
  onCancel: () => void
  onConfirm: () => void
  message: ReactNode
  confirmLabel?: string
  /** the edge of the trigger it lines up with: 'start' for a trigger at the left of its row */
  align?: 'start' | 'end'
  children: ReactNode
}) {
  const t = useT()
  const ref = useRef<HTMLSpanElement>(null)
  const { mounted, leaving } = usePresence(open)

  return (
    <span ref={ref} className="inline-flex">
      {children}
      {mounted && (
        <Popover anchorRef={ref} align={align} onClose={onCancel} leaving={leaving} autoFocus role="dialog" className="w-56 p-3 text-left">
          <p className="mb-3 text-xs leading-relaxed text-sub">{message}</p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md px-2.5 py-1 text-xs text-sub transition duration-150 hover:bg-hover active:scale-[.98]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white transition duration-150 hover:bg-red-700 active:scale-[.98]"
            >
              {confirmLabel ?? t('common.delete')}
            </button>
          </div>
        </Popover>
      )}
    </span>
  )
}
