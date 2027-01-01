import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { HomeDTO, HomeNeedDTO, HomeRecentDTO, HomeTaskDTO, LaterItemDTO, PageMetaDTO } from '@inkling/shared'
import { HOME_RECENT } from '@inkling/shared'
import { useLaterList } from '../laterApi'
import { useT } from '../i18n'
import { commentPreview, laterPreview } from '../lib/commentMarkup'
import { recentEntries, type RecentEntry } from '../lib/recentPages'
import { useClaimClock } from '../lib/rowClaim'
import { relativeTime } from '../lib/time'
import { PageIconGlyph } from './PageIconGlyph'
import { AgentIcon, BellIcon, ClockIcon, EditIcon, FileTextIcon, MentionIcon, MessageIcon } from './Icons'
import { Button, buttonClass } from './ui/Button'
import { Group, ListRow } from './ui/Group'
import { Notice } from './ui/Notice'

const SHORT = 5

/** The first rows, and a button for the others. `rest`: what stands under all of them. */
function Rows<T>({ items, rest, children }: { items: T[]; rest?: ReactNode; children: (item: T) => ReactNode }) {
  const t = useT()
  const [all, setAll] = useState(false)
  return (
    <>
      {(all ? items : items.slice(0, SHORT)).map(children)}
      {!all && items.length > SHORT && (
        <Button size="sm" variant="quiet" onClick={() => setAll(true)}>
          {t('teamAgents.more', { count: items.length - SHORT })}
        </Button>
      )}
      {(all || items.length <= SHORT) && rest}
    </>
  )
}

/**
 * Workspace home under the week (docs/adr/3233-*): what waits for the reader, what AIs are at work on, the pages edited last, and what was set aside.
 * A list with nothing in it is not drawn. `retry`: there is no answer, and that is said; it is not the same as nothing to do.
 */
export function HomeLists({ wsId, pages, home, retry }: { wsId: string; pages: PageMetaDTO[]; home: HomeDTO | undefined; retry?: () => void }) {
  const t = useT()
  const later = (useLaterList(wsId, 'open').data?.items ?? []).filter((i: LaterItemDTO) => i.accessible && !i.done)
  const needs = home?.needs ?? []
  const tasks = home?.tasks ?? []
  const more = (home?.taskCount ?? 0) - tasks.length
  return (
    <>
      {!home && retry && (
        <div data-testid="home-failed">
          <Notice tone="danger" action={<Button size="sm" onClick={retry}>{t('common.retry')}</Button>}>
            {t('home.failed')}
          </Notice>
        </div>
      )}
      {needs.length + tasks.length > 0 && (
        <div className={`grid items-start gap-6 @2xl:gap-5 ${needs.length && tasks.length ? '@2xl:grid-cols-2' : ''}`}>
          {needs.length > 0 && (
            <Group strong title={t('home.needs')} count={needs.length} testId="home-needs" className="min-w-0">
              <Rows items={needs}>{(n) => <NeedRow key={`${n.kind} ${n.kind === 'suggestions' ? n.pageId : n.threadId}`} wsId={wsId} n={n} />}</Rows>
            </Group>
          )}
          {tasks.length > 0 && (
            <Group
              strong
              title={t('home.tasks')}
              count={home?.taskCount}
              testId="home-tasks"
              className="min-w-0"
              action={
                <Link to={`/w/${wsId}/team-agents`} className={buttonClass('quiet', 'sm')}>
                  {t('teamAgents.title')}
                </Link>
              }
            >
              <Rows items={tasks} rest={more > 0 && <p className="px-2 py-1.5 text-xs text-sub">{t('home.more', { count: more })}</p>}>{(x) => <TaskRow key={x.id} wsId={wsId} x={x} />}</Rows>
            </Group>
          )}
        </div>
      )}

      <Recent wsId={wsId} pages={pages} about={home?.recent ?? []} />

      {later.length > 0 && (
        <Group
          strong
          title={t('later.title')}
          count={later.length}
          testId="home-later"
          action={
            <Link to={`/w/${wsId}/later`} className={buttonClass('quiet', 'sm')}>
              {t('home.seeAll')}
            </Link>
          }
        >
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

const ROW = 'home-row'

function NeedRow({ wsId, n }: { wsId: string; n: HomeNeedDTO }) {
  const t = useT()
  const on = (who: string) => <span className="truncate">{[who, n.pageTitle || t('common.untitled')].join(' · ')}</span>
  const at = { to: `/w/${wsId}/p/${n.pageId}`, end: relativeTime(n.at), testId: ROW }
  if (n.kind === 'suggestions') {
    return <ListRow {...at} to={`${at.to}?suggestions=1`} icon={<EditIcon size={16} />} title={t('home.suggestions', { count: n.count })} sub={on(n.by.join(', '))} />
  }
  const to = `${at.to}?thread=${encodeURIComponent(n.threadId)}`
  const text = commentPreview(n.text)
  if (n.kind === 'mention') {
    return <ListRow {...at} to={to} icon={<MentionIcon size={16} />} title={`“${text}”`} sub={on(n.by ? t('home.mentioned', { name: n.by }) : t('home.mentionedGone'))} />
  }
  const client = n.client ?? 'AI'
  return <ListRow {...at} to={to} icon={<MessageIcon size={16} />} title={text} sub={on(n.ofOther ? t('questions.fromOther', { name: n.ofOther, client }) : t('home.questionFrom', { client }))} />
}

/** "for 8 min": since when, as it was written down; not that somebody works at this moment. */
function Since({ since }: { since: string }) {
  const t = useT()
  const min = Math.floor((Math.max(useClaimClock(), Date.parse(since)) - Date.parse(since)) / 60_000)
  if (min < 1) return t('home.sinceNow')
  if (min < 60) return t('home.sinceMin', { count: min })
  return min < 1_440 ? t('home.sinceHours', { count: Math.floor(min / 60) }) : t('home.sinceDays', { count: Math.floor(min / 1_440) })
}

function TaskRow({ wsId, x }: { wsId: string; x: HomeTaskDTO }) {
  const t = useT()
  return (
    <ListRow
      to={`/w/${wsId}/p/${x.id}`}
      testId={ROW}
      icon={<AgentIcon size={16} />}
      title={x.title || t('common.untitled')}
      sub={
        <span className="truncate">
          {[x.person, x.client || 'AI'].filter(Boolean).join(' · ')} · {x.asks ? t('home.waitsForAnswer') : <Since since={x.since} />}
        </span>
      }
      end={x.blocked ? <span className="text-red-600">{t('teamRuns.blocked')}</span> : x.answered ? <span title={t('teamRuns.answeredTip')}>{t('teamRuns.answered')}</span> : x.tasks ? t('home.doneOf', { done: x.done, tasks: x.tasks }) : undefined}
    />
  )
}

function Recent({ wsId, pages, about }: { wsId: string; pages: PageMetaDTO[]; about: HomeRecentDTO[] }) {
  const t = useT()
  const nameOf = (p: PageMetaDTO) => p.title || t('common.untitled')
  const sub = (e: RecentEntry, known: HomeRecentDTO | undefined): string | null | undefined => {
    if (!e.rows.length) return known?.line ?? (e.key === e.page.id ? null : pages.find((p) => p.id === e.key)?.title)
    const names = e.rows.slice(0, 2).map(nameOf).join(', ')
    return e.rows.length > 2 ? t('home.rows', { names, count: e.rows.length - 2 }) : names
  }
  return (
    <Group strong title={t('home.recent')} testId="home-recent">
      {recentEntries(pages, HOME_RECENT).map((e) => {
        const known = about.find((a) => a.id === e.head.id) ?? about.find((a) => a.key === e.key)
        // who edited it is known of the edit the answer is about, not of one that came after
        const by = known?.updatedAt === e.head.updatedAt ? known.by : undefined
        const text = sub(e, known)
        return (
          <ListRow
            key={e.head.id}
            to={`/w/${wsId}/p/${e.page.id}`}
            testId={ROW}
            icon={<PageIconGlyph page={e.page} size={16} />}
            title={nameOf(e.page)}
            sub={text && <span className="truncate">{text}</span>}
            end={<span className="truncate">{[relativeTime(e.head.updatedAt), by && (by.kind === 'me' ? t('home.me') : by.name)].filter(Boolean).join(' · ')}</span>}
          />
        )
      })}
    </Group>
  )
}
