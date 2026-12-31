import { useCallback, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { getConfirm, subscribeConfirm } from '../lib/confirm'
import { useDialogFocus } from '../lib/dialogFocus'
import { usePresence } from '../lib/motion'
import { useT } from '../i18n'
import { buttonClass } from './ui/Button'

// Renderer for the confirm dialog in the lib/confirm store. Mounted once at the AppLayout root.
// Enter = confirm, Esc/outside click = cancel. The confirm button has the focus on open (keeps the keyboard
// delete flow), the keys stay in here and the focus goes back afterwards (lib/dialogFocus.ts).
// With primary 'cancel' the cancel button has the accent, the focus and Enter (docs/adr/2767-*).
export function ConfirmDialog() {
  const req = useSyncExternalStore(subscribeConfirm, getConfirm, () => null)
  const mainRef = useRef<HTMLButtonElement>(null)
  const t = useT()
  // Exit fade (docs/adr/1281-*): the request is gone once resolved, so the last one is shown while leaving.
  const { mounted, leaving } = usePresence(!!req)
  const lastReq = useRef(req)
  if (req) lastReq.current = req

  const box = useRef<HTMLDivElement>(null)
  const cancel = useCallback(() => req?.resolve(false), [req])
  const keys = useDialogFocus({ box, open: !!req, onClose: cancel, first: mainRef })

  const shown = req ?? lastReq.current
  if (!mounted || !shown) return null
  const stay = shown.primary === 'cancel'

  return createPortal(
    <div
      {...keys}
      className={`nd-backdrop fixed inset-0 z-[60] flex items-start justify-center bg-black/30 p-4 pt-[20dvh] ${leaving ? 'nd-out' : ''}`}
      onMouseDown={(e) => {
        if (req && e.target === e.currentTarget) req.resolve(false)
      }}
    >
      <div
        ref={box}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-label={shown.tone === 'plain' ? shown.message.split('\n')[0] : t('common.deleteConfirm')}
        aria-hidden={leaving || undefined}
        className={`nd-dialog w-full max-w-xs nd-box p-5 outline-none ${leaving ? 'nd-out' : ''}`}
      >
        <p className="mb-4 whitespace-pre-line text-sm leading-relaxed text-ink">{shown.message}</p>
        <div className="flex justify-end gap-2">
          {stay ? (
            <>
              <button
                type="button"
                onClick={() => req?.resolve(true)}
                className={buttonClass()}
              >
                {shown.confirmLabel}
              </button>
              <button
                ref={mainRef}
                type="button"
                onClick={() => req?.resolve(false)}
                className={buttonClass('primary')}
              >
                {shown.cancelLabel ?? t('common.cancel')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => req?.resolve(false)}
                className={buttonClass('quiet')}
              >
                {shown.cancelLabel ?? t('common.cancel')}
              </button>
              <button
                ref={mainRef}
                type="button"
                onClick={() => req?.resolve(true)}
                className={buttonClass(shown.tone === 'plain' ? 'primary' : 'dangerFill')}
              >
                {shown.confirmLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
