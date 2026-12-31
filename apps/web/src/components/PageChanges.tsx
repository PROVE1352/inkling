import { useState } from 'react'
import { Link } from 'react-router'
import type { ActivityItemDTO } from '@inkling/shared'
import { tMaybe, useT } from '../i18n'
import { relativeTime } from '../lib/time'
import { usePageChanges } from '../revertApi'
import { RevertDialog, type RevertSource } from './RevertDialog'

// Recent changes of this page in the right panel's History (docs/adr/1620-*): who changed which
// section, agents marked "via …", and a revert action on agent changes and on reverts themselves.

export function revertSourceOf(it: ActivityItemDTO): RevertSource {
  return {
    seq: it.seq,
    pageId: it.pageId,
    pageTitle: it.pageTitle,
    headingPath: it.headingPath,
    via: it.via,
    actor: it.actor,
    changedAt: it.changedAt,
    isRevert: it.revert?.isRevert,
  }
}

/** The change can be offered for a revert in the lists: an agent's change, or a revert itself. */
export function offersRevert(it: ActivityItemDTO): boolean {
  return !!it.revert?.revertable && (!!it.via || !!it.revert.isRevert)
}

export function PageChanges({ wsId, pageId, readOnly }: { wsId: string; pageId: string; readOnly: boolean }) {
  const t = useT()
  const q = usePageChanges(pageId, true)
  const [source, setSource] = useState<RevertSource | null>(null)
  const items = (q.data?.items ?? []).filter((it) => it.kind !== 'page_added')
  if (!items.length) return null
  return (
    <div className="mt-1 flex flex-col" data-testid="page-changes">
      <span className="px-2 py-1 text-xs font-medium text-sub">{t('revert.recentChanges')}</span>
      <ul className="flex flex-col">
        {items.slice(0, 6).map((it) => (
          <li key={it.seq} className="flex min-h-8 items-center gap-1.5 px-2 text-[0.8125rem]" data-testid="page-change">
            <span className="min-w-0 flex-1 truncate">
              <span className="text-ink">{it.actor?.name ?? t('activity.someone')}</span>
              {it.via && <span className="ml-1 rounded bg-hover px-1 text-xs text-sub">{it.via}</span>}
              {it.revert?.isRevert && <span className="ml-1 rounded bg-hover px-1 text-xs text-sub">{t('revert.badgeRevert')}</span>}
              <span className="text-sub"> · {it.headingPath || (tMaybe(`activity.kind.${it.kind}`) ?? it.kind)}</span>
            </span>
            {it.revert?.revertedBy ? (
              <span className="shrink-0 text-xs text-sub" title={t('revert.revertedBy', { name: it.revert.revertedBy.name })}>
                {t('revert.reverted')}
              </span>
            ) : (
              !readOnly &&
              offersRevert(it) && (
                <button
                  type="button"
                  onClick={() => setSource(revertSourceOf(it))}
                  className="nd-tap shrink-0 rounded-sm px-1.5 py-0.5 text-xs text-ink transition-colors duration-150 hover:bg-hover"
                  data-testid="page-change-revert"
                >
                  {it.revert?.isRevert ? t('revert.undoShort') : t('revert.short')}
                </button>
              )
            )}
            <span className="shrink-0 text-xs text-sub">{relativeTime(it.changedAt)}</span>
          </li>
        ))}
      </ul>
      <Link to={`/w/${wsId}/activity?rootId=${pageId}`} className="nd-pane-row text-sub!">
        {t('revert.allChanges')}
      </Link>
      <RevertDialog wsId={wsId} source={source} onClose={() => setSource(null)} />
    </div>
  )
}
