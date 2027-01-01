import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import type { TimelineItemDTO } from '@inkling/shared'
import { useMembers } from '../api'
import { AgentIcon, ArrowLeftIcon, CheckIcon, ChevronRightIcon, ClockIcon, DatabaseIcon, EditIcon, FileTextIcon, HistoryIcon, MessageIcon, RestoreIcon } from '../components/Icons'
import { Spinner } from '../components/Spinner'
import { Button, IconButton } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { fmtDate, useT } from '../i18n'
import { localDayKey } from '../lib/activity'
import { opensMore, timelineFrom, timelineLine, timelineMark, type TimelineMark } from '../lib/agentTimeline'
import { dayName } from '../lib/dayName'
import { useClaimClock } from '../lib/rowClaim'
import { formatDateTime } from '../lib/time'
import { startOfToday, useAgentConnections, useAgentTimeline, useTeamAgents } from '../teamAgentsApi'

// What one AI of a person did here (/w/:wsId/team-agents/:userId?app=…, docs/adr/3221-*, 3223-*), by day, newest first. Things on pages the reader
// cannot open are not in the answer of the server; nothing here counts what is missing.

const DAY_MS = 86_400_000
const ICONS: Record<TimelineMark, ReactNode> = {
  claim: <AgentIcon size={16} />,
  done: <CheckIcon size={16} />,
  back: <RestoreIcon size={16} />,
  time: <ClockIcon size={16} />,
  question: <MessageIcon size={16} />,
  rows: <DatabaseIcon size={16} />,
  edit: <EditIcon size={16} />,
}
const clock = (iso: string) => fmtDate(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** "14:20", "11:02~13:37", and with the day when it began on another one. */
function When({ i }: { i: TimelineItemDTO }) {
  const from = timelineFrom(i)
  const day = from && localDayKey(from) !== localDayKey(i.at) ? `${fmtDate(from, { month: 'numeric', day: 'numeric' })} ` : ''
  return (
    <time dateTime={i.at} title={from ? `${formatDateTime(from)} ~ ${formatDateTime(i.at)}` : formatDateTime(i.at)} className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-sub">
      {from && `${day}${clock(from)}~`}
      {clock(i.at)}
    </time>
  )
}

function Item({ wsId, i }: { wsId: string; i: TimelineItemDTO }) {
  const t = useT()
  const now = useClaimClock()
  const [open, setOpen] = useState(false)
  const title = i.pageTitle || t('common.untitled')
  const more = opensMore(i)
  const body = (
    <>
      <span className="flex w-5 shrink-0 justify-center text-sub">{ICONS[timelineMark(i)]}</span>
      <RowText
        title={title}
        sub={
          <>
            <span className="truncate">{timelineLine(i, now)}</span>
            {more && <ChevronRightIcon size={12} className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />}
          </>
        }
      />
      <When i={i} />
    </>
  )
  const to = `/w/${wsId}/p/${i.pageId}`
  return (
    <li data-testid="timeline-item" data-kind={i.kind}>
      {more ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="nd-row">
          {body}
        </button>
      ) : (
        <Link to={to} className="nd-row">
          {body}
        </Link>
      )}
      {open && (
        <div className="flex flex-col gap-1 pb-2 pl-[2.375rem] pr-2 text-sm leading-relaxed text-ink" data-testid="timeline-more">
          {i.kind === 'asked' && (
            <>
              <p className="whitespace-pre-wrap break-words">{i.text}</p>
              {i.answer && (
                <p className="whitespace-pre-wrap break-words">
                  <span className="text-sub">{i.answer.by || t('agentTimeline.somebody')}: </span>
                  {i.answer.text}
                </p>
              )}
            </>
          )}
          {i.kind === 'status' && i.evidence && <p className="whitespace-pre-wrap break-words">{i.evidence}</p>}
          {i.kind === 'status' && !!i.sources?.length && (
            <div className="flex flex-wrap items-center gap-x-3 text-xs text-sub">
              {t('agentTimeline.sources')}
              {i.sources.map((s) => (
                <Link key={s.id} to={`/w/${s.workspaceId}/p/${s.id}`} className="inline-flex min-h-6 min-w-0 items-center gap-1 text-ink hover:underline pointer-coarse:min-h-11">
                  <FileTextIcon size={12} className="shrink-0" />
                  <span className="truncate">{s.title || t('common.untitled')}</span>
                  {s.changed && <span className="shrink-0 text-sub">{t('agentTimeline.sourceChanged')}</span>}
                </Link>
              ))}
            </div>
          )}
          <Link to={to} className="inline-flex min-h-6 items-center self-start text-xs text-accent hover:underline pointer-coarse:min-h-11">
            {t('agentTimeline.openPage')}
          </Link>
        </div>
      )}
    </li>
  )
}

export function AgentTimelineView() {
  const { wsId = '', userId = '' } = useParams()
  const client = useSearchParams()[0].get('app') ?? ''
  return <Timeline key={`${wsId}/${userId}/${client}`} wsId={wsId} userId={userId} client={client} />
}

function Timeline({ wsId, userId, client }: { wsId: string; userId: string; client: string }) {
  const t = useT()
  const navigate = useNavigate()
  const list = useAgentTimeline(wsId, userId, client)
  const person = useMembers(wsId).data?.find((m) => m.id === userId)?.name
  const links = useAgentConnections(wsId).data?.filter((c) => c.userId === userId && c.client === client).length
  const team = useTeamAgents(wsId, useMemo(() => startOfToday(), [])).data
  // not known before it is there: no claims is said of a list that came
  const held = team && (team.people.find((p) => p.userId === userId)?.claims.filter((c) => c.client === client && !c.hidden && !c.ended).length ?? 0)
  const days = useMemo(() => {
    const out: { day: string; items: TimelineItemDTO[] }[] = []
    const seen = new Set<string>()
    for (const i of list.data?.pages.flatMap((p) => p.items) ?? []) {
      // what went on while the list was read in parts may be in two of them
      if (seen.has(i.id)) continue
      seen.add(i.id)
      const day = localDayKey(i.at)
      if (out.at(-1)?.day === day) out.at(-1)!.items.push(i)
      else out.push({ day, items: [i] })
    }
    return out
  }, [list.data])
  const last = list.data?.pages.at(-1)
  // the whole time it goes back to was not read: what is left out is said
  const whole = !last || Date.now() - Date.parse(last.since) > 29 * DAY_MS
  const facts = [
    person && t('agentTimeline.of', { name: person }),
    held !== undefined ? (held ? t('agentTimeline.holds', { count: held }) : t('agentTimeline.holdsNone')) : null,
    links === undefined ? null : links ? t('teamAgents.connectionsOf', { count: links }) : t('teamAgents.gone'),
  ].filter(Boolean)

  return (
    <Screen
      title={client || t('teamAgents.title')}
      back={
        <IconButton label={t('teamAgents.title')} onClick={() => navigate(`/w/${wsId}/team-agents`)} data-testid="timeline-back">
          <ArrowLeftIcon size={18} />
        </IconButton>
      }
    >
      <p className="-mt-2 px-2 text-sm text-ink" data-testid="timeline-facts">
        {facts.join(' · ')}
      </p>
      {list.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size={20} />
        </div>
      ) : list.isError && !list.data ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void list.refetch()}>{t('common.retry')}</Button>}>
          {t('agentTimeline.failed')}
        </Notice>
      ) : (
        <>
          {days.length === 0 ? (
            <div data-testid="timeline-empty">
              <EmptyState icon={<HistoryIcon size={20} />} title={t('agentTimeline.empty')} />
            </div>
          ) : (
            days.map((d) => (
              <Group key={d.day} title={dayName(d.day)} testId="timeline-day">
                <ul>
                  {d.items.map((i) => (
                    <Item key={i.id} wsId={wsId} i={i} />
                  ))}
                </ul>
              </Group>
            ))
          )}
          {list.hasNextPage && (
            <Button size="sm" className="self-start" busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()} data-testid="timeline-more-button">
              {t('agentTimeline.more')}
            </Button>
          )}
          <p className="px-2 text-xs leading-relaxed text-sub" data-testid="timeline-foot">
            {!list.hasNextPage && days.length > 0 && !whole && `${t('agentTimeline.allSince', { time: formatDateTime(last!.since) })} `}
            {t('agentTimeline.known')}
          </p>
        </>
      )}
    </Screen>
  )
}
