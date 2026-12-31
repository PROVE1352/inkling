import { lazy, Suspense, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useT } from '../../i18n'
import { outbox, useOfflineStatus } from './runtime'

const RecoveryDialog = lazy(() => import('./RecoveryDialog').then((m) => ({ default: m.RecoveryDialog })))

/** titles named at once; the next one takes the place of a page that was opened */
const LINKS = 3

/**
 * One line above every page while the app runs without the server (docs/adr/2204-*): what you see
 * comes from this device and how many pages still wait to be uploaded or were kept for recovery. Also
 * shown while online when there is something in recovery, storage failed or the server refuses a page,
 * since those need the user, and while edits of pages that are not open are on their way up (docs/adr/3044-*).
 */
export function OfflineBanner() {
  const t = useT()
  const { wsId } = useParams()
  const s = useOfflineStatus()
  const [reviving, setReviving] = useState(false)
  const away = s.offline || s.fromDevice
  const failed = s.enabled && (s.storage === 'failed' || s.storage === 'unavailable')
  const waiting = away ? [] : s.waiting.filter((w) => !w.sent)
  if (!away && !failed && s.recovery === 0 && waiting.length === 0 && !s.refused && !reviving) return null
  const parts: string[] = []
  if (away) parts.push(t('offline.banner'))
  if (failed) parts.push(t(s.storage === 'failed' ? 'offline.storageFailed' : 'offline.storageUnavailable'))
  if (s.refused) parts.push(t('offline.refused', { count: s.refused.count, why: s.refused.why }))
  if (waiting.length > 0) parts.push(t('offline.waiting', { count: waiting.length }))
  else if (s.pendingPages > 0) parts.push(t('offline.pendingPages', { count: s.pendingPages }))
  return (
    <div
      role="status"
      data-testid="offline-banner"
      data-offline={away ? '1' : '0'}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-amber-500/10 px-4 py-1.5 text-xs text-ink"
    >
      {parts.length > 0 && <span className="min-w-0">{parts.join(' · ')}</span>}
      {waiting.slice(0, LINKS).map((p) => (
        <Link
          key={p.pageId}
          to={`/w/${p.wsId}/p/${p.pageId}`}
          className="inline-flex min-w-0 max-w-48 items-center text-accent hover:underline pointer-coarse:min-h-11"
          data-testid="offline-waiting-link"
        >
          <span className="truncate">{p.title || t('common.untitled')}</span>
        </Link>
      ))}
      {s.refused && !away && (
        <button type="button" onClick={() => void outbox.run()} className="inline-flex items-center text-accent hover:underline pointer-coarse:min-h-11">
          {t('common.retry')}
        </button>
      )}
      {s.recovery > 0 && wsId && (
        <>
          <Link to={`/w/${wsId}/settings#offline`} className="inline-flex items-center text-accent hover:underline pointer-coarse:min-h-11" data-testid="offline-recovery-link">
            {t('offline.recoveryCount', { count: s.recovery })}
          </Link>
          {!away && (
            <button type="button" onClick={() => setReviving(true)} className="inline-flex items-center text-accent hover:underline pointer-coarse:min-h-11" data-testid="offline-revive">
              {t('offline.reviveAll')}
            </button>
          )}
        </>
      )}
      {reviving && (
        <Suspense fallback={null}>
          <RecoveryDialog open onClose={() => setReviving(false)} />
        </Suspense>
      )}
    </div>
  )
}
