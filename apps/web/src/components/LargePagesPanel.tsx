import { Link } from 'react-router'
import { ApiError } from '../api'
import { fmtRelative, useT } from '../i18n'
import { fmtSize, fmtTokens, useLargePages } from '../largePagesApi'
import { FileTextIcon } from './Icons'
import { Spinner } from './Spinner'
import { Group } from './ui/Group'
import { Notice } from './ui/Notice'

// Workspace settings → Large pages (owners and admins, docs/adr/1103-*): pages over the large-page
// thresholds, largest first, with what their version history stores.
export function LargePagesPanel({ wsId }: { wsId: string }) {
  const t = useT()
  const q = useLargePages(wsId)
  if (q.isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner size={18} />
      </div>
    )
  }
  if (q.error || !q.data) {
    return (
      <Notice tone="danger">{q.error instanceof ApiError ? q.error.message : t('largePages.loadError')}</Notice>
    )
  }
  const { pages, thresholds } = q.data
  return (
    <div>
      <Group count={pages.length} testId="large-pages-list" title={t('largePages.title')}>
        {pages.length === 0 ? (
          <p className="px-2 py-2 text-sm text-sub">{t('largePages.empty')}</p>
        ) : (
          pages.map((p) => (
            <Link key={p.id} to={`/w/${wsId}/p/${p.id}`} className="nd-row">
              <span className="flex w-5 shrink-0 justify-center text-[0.9375rem] leading-none text-sub">{p.icon ?? <FileTextIcon size={16} />}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{p.title || t('common.untitled')}</span>
                <span className="text-xs leading-4 text-sub">
                  {t('largePages.colTokens')} {fmtTokens(p.tokens)} · {t('largePages.colUpdated')} {fmtRelative(p.updatedAt)} ·{' '}
                  {t('largePages.colHistory')} {t('largePages.history', { size: fmtSize(p.snapshotBytes), count: p.snapshotCount })}
                </span>
              </span>
              <span className="shrink-0 text-xs tabular-nums text-ink" title={t('largePages.colSize')}>
                {fmtSize(p.stateBytes)}
              </span>
            </Link>
          ))
        )}
      </Group>
      <p className="mt-2 px-4 text-xs leading-relaxed text-sub">
        {t('largePages.intro', { size: fmtSize(thresholds.stateBytes), tokens: fmtTokens(thresholds.tokens) })}
      </p>
    </div>
  )
}
