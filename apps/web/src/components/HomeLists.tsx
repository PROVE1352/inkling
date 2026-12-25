import { type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import type { DueItemDTO, LaterItemDTO, PageMetaDTO } from '@inkling/shared'
import { useDue } from '../api'
import { useLaterList } from '../laterApi'
import { useT } from '../i18n'
import { laterPreview } from '../lib/commentMarkup'
import { itemHref, itemKey, itemSource } from '../lib/dateItems'
import { relativeTime } from '../lib/time'
import { PageIconGlyph } from './PageIconGlyph'
import { AlarmIcon, BellIcon, ClockIcon, FileTextIcon, MessageIcon } from './Icons'

const SHORT = 5

// Workspace home: what was edited last, what is due today and what was set aside, each a short list with a
// way to the whole of it. A list with nothing in it is not drawn. The counts are the sidebar's own queries.
export function HomeLists({ wsId, recent }: { wsId: string; recent: PageMetaDTO[] }) {
  const t = useT()
  const navigate = useNavigate()
  const due = useDue(wsId).data
  const today = (due?.items ?? []).filter((i: DueItemDTO) => i.section === 'today' && !i.done)
  const overdue = due?.counts.overdue ?? 0
  const later = (useLaterList(wsId, 'open').data?.items ?? []).filter((i: LaterItemDTO) => i.accessible && !i.done)

  return (
    <div className="flex flex-col gap-7">
      {(today.length > 0 || overdue > 0) && (
        <Section
          title={t('home.dueToday')}
          count={today.length}
          testId="home-due"
          // what is late is said, not listed: the due screen has it
          more={overdue > 0 ? t('home.overdue', { count: overdue }) : t('home.seeAll')}
          late={overdue > 0}
          onMore={() => navigate(`/w/${wsId}/due`)}
        >
          {today.slice(0, SHORT).map((i) => (
            <Row
              key={itemKey(i)}
              icon={i.kind !== 'task' && i.icon ? i.icon : <AlarmIcon size={15} />}
              title={i.title}
              end={itemSource(i)}
              onOpen={() => navigate(itemHref(wsId, i))}
            />
          ))}
          {today.length === 0 && <li className="px-2 py-1.5 text-sm text-sub">{t('home.dueNone')}</li>}
        </Section>
      )}

      <Section title={t('home.recent')} testId="home-recent">
        {recent.map((p) => (
          <Row
            key={p.id}
            icon={<PageIconGlyph page={p} size={15} />}
            title={p.title}
            end={relativeTime(p.updatedAt)}
            onOpen={() => navigate(`/w/${wsId}/p/${p.id}`)}
          />
        ))}
      </Section>

      {later.length > 0 && (
        <Section title={t('later.title')} count={later.length} testId="home-later" more={t('home.seeAll')} onMore={() => navigate(`/w/${wsId}/later`)}>
          {later.slice(0, SHORT).map((i) => (
            <Row
              key={i.id}
              icon={i.kind === 'thread' ? <MessageIcon size={15} /> : i.kind === 'notification' ? <BellIcon size={15} /> : i.remindAt ? <ClockIcon size={15} /> : <FileTextIcon size={15} />}
              title={i.pageTitle}
              end={laterPreview(i) ?? relativeTime(i.createdAt)}
              onOpen={() => navigate(`/w/${wsId}/p/${i.pageId}${i.threadId ? `?thread=${i.threadId}` : ''}`)}
            />
          ))}
        </Section>
      )}
    </div>
  )
}

function Section({
  title,
  count,
  more,
  late = false,
  onMore,
  testId,
  children,
}: {
  title: string
  count?: number
  more?: string
  late?: boolean
  onMore?: () => void
  testId: string
  children: ReactNode
}) {
  return (
    <section data-testid={testId}>
      <h2 className="mb-1 flex items-center gap-1.5 px-2 text-xs font-semibold text-sub">
        {title}
        {!!count && <span className="font-medium tabular-nums">{count}</span>}
        {more && onMore && (
          <button
            type="button"
            onClick={onMore}
            className={`ml-auto rounded px-1 py-0.5 font-medium transition-colors hover:bg-hover ${late ? 'text-red-600' : 'text-sub hover:text-ink'}`}
          >
            {more}
          </button>
        )}
      </h2>
      <ul>{children}</ul>
    </section>
  )
}

function Row({ icon, title, end, onOpen }: { icon: ReactNode; title: string | null; end: string; onOpen: () => void }) {
  const t = useT()
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-ink transition-colors duration-150 hover:bg-hover pointer-coarse:min-h-11"
      >
        <span className="flex w-5 shrink-0 justify-center text-[15px] leading-none text-sub">{icon}</span>
        <span className="min-w-0 flex-1 truncate">{title || t('common.untitled')}</span>
        <span className="max-w-[40%] shrink-0 truncate text-xs text-sub">{end}</span>
      </button>
    </li>
  )
}
