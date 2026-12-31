import { Link } from 'react-router'
import type { DueItemDTO, LaterItemDTO, PageMetaDTO } from '@inkling/shared'
import { useDue } from '../api'
import { useLaterList } from '../laterApi'
import { useT } from '../i18n'
import { laterPreview } from '../lib/commentMarkup'
import { itemKey, useDateItemActions } from '../lib/dateItems'
import { relativeTime } from '../lib/time'
import { DueRow } from './DueRow'
import { PageIconGlyph } from './PageIconGlyph'
import { AlarmIcon, BellIcon, ChevronRightIcon, ClockIcon, FileTextIcon, MessageIcon } from './Icons'
import { buttonClass } from './ui/Button'
import { Group, ListRow } from './ui/Group'

const SHORT = 5

// Workspace home: what is due today (ticked off here), what was edited last and what was set aside, each a short
// list with a way to the whole of it. A list with nothing in it is not drawn. The counts are the sidebar's own queries.
export function HomeLists({ wsId, recent }: { wsId: string; recent: PageMetaDTO[] }) {
  const t = useT()
  const due = useDue(wsId).data
  const { setDone } = useDateItemActions(wsId)
  const today = (due?.items ?? []).filter((i: DueItemDTO) => i.section === 'today' && !i.done)
  const overdue = due?.counts.overdue ?? 0
  const later = (useLaterList(wsId, 'open').data?.items ?? []).filter((i: LaterItemDTO) => i.accessible && !i.done)
  const all = (to: string) => (
    <Link to={to} className={buttonClass('quiet', 'sm')}>
      {t('home.seeAll')}
    </Link>
  )

  return (
    <>
      {(today.length > 0 || overdue > 0) && (
        <Group title={t('home.dueToday')} count={today.length || undefined} testId="home-due" action={all(`/w/${wsId}/due`)}>
          <ul>
            {today.slice(0, SHORT).map((i) => (
              <DueRow key={itemKey(i)} item={i} wsId={wsId} date={false} short onToggle={(x) => void setDone(x, !x.done)} />
            ))}
            {today.length === 0 && <li className="nd-row text-sub">{t('home.dueNone')}</li>}
          </ul>
          {/* what is late is said, not listed: the due screen has it */}
          {overdue > 0 && (
            <ListRow
              to={`/w/${wsId}/due`}
              icon={<AlarmIcon size={16} className="text-red-600" />}
              title={<span className="text-red-600">{t('home.overdue', { count: overdue })}</span>}
              end={<ChevronRightIcon size={15} />}
            />
          )}
        </Group>
      )}

      <Group title={t('home.recent')} testId="home-recent">
        {recent.map((p) => (
          <ListRow
            key={p.id}
            to={`/w/${wsId}/p/${p.id}`}
            icon={<PageIconGlyph page={p} size={16} />}
            title={p.title || t('common.untitled')}
            end={relativeTime(p.updatedAt)}
          />
        ))}
      </Group>

      {later.length > 0 && (
        <Group title={t('later.title')} count={later.length} testId="home-later" action={all(`/w/${wsId}/later`)}>
          {later.slice(0, SHORT).map((i) => (
            <ListRow
              key={i.id}
              to={`/w/${wsId}/p/${i.pageId}${i.threadId ? `?thread=${i.threadId}` : ''}`}
              icon={i.kind === 'thread' ? <MessageIcon size={16} /> : i.kind === 'notification' ? <BellIcon size={16} /> : i.remindAt ? <ClockIcon size={16} /> : <FileTextIcon size={16} />}
              title={i.pageTitle || t('common.untitled')}
              end={laterPreview(i) ?? relativeTime(i.createdAt)}
            />
          ))}
        </Group>
      )}
    </>
  )
}
