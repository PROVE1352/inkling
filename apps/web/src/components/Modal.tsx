import { useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'
import { useDialogFocus } from '../lib/dialogFocus'
import { usePresence } from '../lib/motion'
import { XIcon } from './Icons'
import { IconButton } from './ui/Button'

// Lightweight shared modal. Rendered in a portal; closes on Esc or an outside click. While it is open the keyboard is
// its own (lib/dialogFocus.ts): a field that wants the focus first needs only to be the first one, or autoFocus.
// Opens with a fade + scale (a rise from below on phones) and closes with a short fade (docs/adr/1281-*).
// While closing it shows the last children it rendered open, so a caller that clears its state in
// onClose never renders half-empty content during the exit, and it takes no input.
export function Modal({
  open,
  onClose,
  title,
  children,
  size = 'sm',
}: {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
  /** sm = forms (default); md = forms with a list; lg = galleries and two-pane dialogs; xl = whole pages beside a list. */
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  const t = useT()
  const { mounted, leaving } = usePresence(open)
  const last = useRef<{ title?: string; children: ReactNode }>({ title, children })
  if (open) last.current = { title, children }

  const box = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const keys = useDialogFocus({ box, open, onClose })

  if (!mounted) return null
  const shown = open ? { title, children } : last.current

  return createPortal(
    <div
      {...keys}
      className={`nd-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 ${leaving ? 'nd-out' : ''}`}
      onMouseDown={(e) => {
        if (open && e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={shown.title ? titleId : undefined}
        tabIndex={-1}
        aria-hidden={leaving || undefined}
        className={`nd-dialog max-h-full w-full ${size === 'xl' ? 'max-w-6xl' : size === 'lg' ? 'max-w-3xl' : size === 'md' ? 'max-w-lg' : 'max-w-sm'} overflow-y-auto nd-box p-5 outline-none ${leaving ? 'nd-out' : ''}`}
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id={titleId} className="min-w-0 text-base font-semibold text-ink [overflow-wrap:anywhere]">{shown.title}</h2>
          <IconButton label={t('common.close')} onClick={onClose} disabled={leaving} className="-mr-1.5">
            <XIcon size={18} />
          </IconButton>
        </div>
        {shown.children}
      </div>
    </div>,
    document.body,
  )
}
