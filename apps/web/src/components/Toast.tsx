import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { dismissToast, getToasts, subscribeToasts } from '../lib/toast'
import { useT } from '../i18n'
import { XIcon } from './Icons'

// Bottom-right toast stack. Subscribes to the module store in lib/toast. Mounted once in AppLayout.
export function ToastContainer() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getToasts)
  const tr = useT()

  if (typeof document === 'undefined') return null

  return createPortal(
    <div className="nd-toasts pointer-events-none fixed bottom-[calc(1rem+var(--nd-foot,0px))] right-4 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={`nd-toast pointer-events-auto flex items-center gap-2 nd-menu py-1.5! pl-3.5! pr-1.5! text-sm text-ink ${t.leaving ? 'nd-out' : ''}`}
        >
          <span className={`min-w-0 flex-1 ${t.wrap ? 'line-clamp-4 break-keep break-words' : 'truncate'}`}>{t.message}</span>
          {t.actionLabel && (
            <button
              type="button"
              onClick={() => {
                t.onAction?.()
                dismissToast(t.id)
              }}
              className="nd-btn nd-btn-sm nd-tap"
            >
              {t.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            aria-label={tr('common.close')}
            className="nd-icon-btn nd-tap"
          >
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </div>,
    document.body,
  )
}
