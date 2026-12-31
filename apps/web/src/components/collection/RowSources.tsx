import { useQuery } from '@tanstack/react-query'
import type { BasisDTO } from '@inkling/shared'
import { Link } from 'react-router'
import { api } from '../../api'
import { useT } from '../../i18n'
import { oneEach } from '../../lib/rowSources'
import { relativeTime } from '../../lib/time'
import { FileTextIcon } from '../Icons'

/** Above the change history of a row: the pages an agent wrote it from, and which of them say something else by now (docs/adr/3162-*). Nothing for most rows. */
export function RowSources({ rowId, onOpen }: { rowId: string; onOpen: () => void }) {
  const t = useT()
  // opened to see what is so now: always asked for again
  const { data } = useQuery({ queryKey: ['rowSources', rowId], queryFn: () => api<BasisDTO>(`/api/pages/${rowId}/basis`), staleTime: 0, gcTime: 0 })
  const list = oneEach(data?.sources ?? [])
  if (!list.length) return null
  return (
    <section className="mb-5" data-testid="row-sources" aria-label={t('rowSources.title')}>
      <h3 className="text-xs font-medium leading-7 text-sub">{t('rowSources.title')}</h3>
      <ul>
        {list.map((s) => (
          <li key={s.id}>
            <Link to={`/w/${s.workspaceId}/p/${s.id}`} onClick={onOpen} className="flex min-h-9 items-center gap-2 rounded-md px-2 text-sm text-ink hover:bg-hover">
              <FileTextIcon size={15} className="shrink-0 text-sub" />
              <span className="min-w-0 flex-1 truncate">{s.title.trim() || t('rowHistory.untitled')}</span>
              {s.changed && (
                <span className="shrink-0 text-xs text-sub" title={s.changedAt ? new Date(s.changedAt).toLocaleString() : undefined}>
                  {s.changedAt ? t('rowSources.changedAt', { time: relativeTime(s.changedAt) }) : t('rowSources.changed')}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
