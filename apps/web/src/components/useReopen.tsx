import { useCallback, useState, type ReactNode } from 'react'
import { useT, type TKey } from '../i18n'
import type { BlockedReason } from '../lib/useCollabDoc'

const BLOCKED_TEXT: Record<BlockedReason, TKey> = {
  outdated: 'offline.blocked.outdated',
  restored: 'offline.blocked.restored',
  replaced: 'offline.blocked.replaced',
  readonly: 'offline.blocked.readonly',
  trashed: 'offline.blocked.trashed',
  gone: 'offline.blocked.gone',
}

/** Opens a page anew from the server when the sync gate gave its document up (`epoch` is the key), and says why. */
export function useReopen(): { epoch: number; notice: ReactNode; onReopen: (why: BlockedReason | null) => void } {
  const t = useT()
  const [epoch, setEpoch] = useState(0)
  const [why, setWhy] = useState<BlockedReason | null>(null)
  const onReopen = useCallback((reason: BlockedReason | null) => {
    if (reason) setWhy(reason)
    window.setTimeout(() => setEpoch((e) => e + 1), 0)
  }, [])
  const notice = why && (
    <div role="status" data-testid="offline-blocked" className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-ink">
      <span className="min-w-0 flex-1">{t(BLOCKED_TEXT[why])}</span>
      <button type="button" onClick={() => setWhy(null)} className="shrink-0 text-xs text-sub hover:text-ink">
        {t('common.close')}
      </button>
    </div>
  )
  return { epoch, notice, onReopen }
}
