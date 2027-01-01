import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import type { SuggestOnlyDTO, TeamAgentsDTO, TeamClaimDTO, TeamPersonDTO, TeamRunDTO, TeamSuggestionDTO } from '@inkling/shared'
import { useMe, useWorkspaces } from '../api'
import { AgentIcon, ChevronRightIcon, ClockIcon, EyeOffIcon, RestoreIcon } from '../components/Icons'
import { RowMenu } from '../components/RowMenu'
import { Spinner } from '../components/Spinner'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, buttonClass } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Segmented } from '../components/ui/Field'
import { HelpButton } from '../components/ui/Help'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { fmtDate, useT } from '../i18n'
import { claimLeft, useClaimClock, workerName } from '../lib/rowClaim'
import { agentsOfPerson, withoutOld, type AgentAtWork } from '../lib/teamBoard'
import { relativeTime } from '../lib/time'
import { useOnboarding } from '../onboarding/api'
import { AI_CONNECT_PATH, samplePageOf } from '../onboarding/firstSteps'
import { OpenQuestions } from '../components/comments/OpenQuestions'
import { useThreads } from '../laterApi'
import { shortcutLabel, useCommand, useShortcutKeys } from '../lib/shortcuts'
import { useAskedNow } from '../lib/askedNow'
import { nextStop, questionsByRun, spreadOf, stopKey, waitingStops, withLooked } from '../lib/teamRuns'
import { markRunSeen, qkTeamAgents, startOfToday, suggestOnlyOf, useReleaseConnectionHere, useReleaseRow, useTeamAgents } from '../teamAgentsApi'
import { AgentRules } from './AgentRulesView'
import { OldSuggestions } from './OldSuggestions'
import { TeamRuns } from './TeamRuns'

// Team agents (docs/adr/1862-*, 3101-*): a person, the AIs of that person, and under each AI the suggestions that wait
// for a person, what its workers have in hand, and what it did today. Pages the viewer cannot open have no title or section.

const clock = (iso: string) => fmtDate(iso, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** A name of the grey line over a few rows, on the line of the names under it. */
const PART = 'mt-2 flex min-h-6 items-center gap-1.5 pl-[2.875rem] pr-2 text-xs text-sub'
/** Rows of an AI stand under its name, not under its tile. */
const ROW = 'nd-row nd-row-press group/row py-0.5! pl-[2.875rem]!'

function PageName({ wsId, pageId, title, hidden, anchor }: { wsId: string; pageId: string; title: string | null; hidden: boolean; anchor: string | null }) {
  const t = useT()
  if (hidden) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-sub">
        <EyeOffIcon size={14} className="shrink-0" />
        <span className="truncate">{t('teamAgents.hiddenPage')}</span>
      </span>
    )
  }
  return (
    <Link to={`/w/${wsId}/p/${pageId}`} className="nd-row-main static!" title={title || t('common.untitled')}>
      <span className="truncate">{title || t('common.untitled')}</span>
      {anchor && <span className="ml-1.5 max-w-[40%] shrink-0 truncate text-xs text-sub">§{anchor}</span>}
    </Link>
  )
}

/** The first rows of a long list, and a button for the rest. */
function Rows<T>({ items, first, children }: { items: T[]; first: number; children: (item: T, i: number) => ReactNode }) {
  const t = useT()
  const [all, setAll] = useState(false)
  // one more row takes no more room than the button would
  const cut = !all && items.length > first + 1
  return (
    <>
      <ul>{(cut ? items.slice(0, first) : items).map(children)}</ul>
      {cut && (
        <div className="pl-[2.375rem]">
          <Button size="sm" variant="quiet" onClick={() => setAll(true)}>
            {t('teamAgents.more', { count: items.length - first })}
          </Button>
        </div>
      )}
    </>
  )
}

function ClaimRow({ wsId, c, named, first, mayFree }: { wsId: string; c: TeamClaimDTO; /** the AI has workers with names */ named: boolean; /** of its worker */ first: boolean; mayFree: boolean }) {
  const t = useT()
  const free = useReleaseRow(wsId)
  const { ended, minutes } = claimLeft({ ended: !!c.ended, expiresAt: c.expiresAt }, useClaimClock())
  const worker = workerName(c.agent, c.run) || (named ? t('teamAgents.unnamed') : '')
  const time = ended ? t('teamAgents.claimEnded', { time: clock(c.expiresAt) }) : t('teamAgents.claimLeft', { min: minutes })
  const title = c.hidden ? t('teamAgents.hiddenPage') : c.pageTitle || t('common.untitled')
  return (
    <li className={ROW} data-testid="team-claim">
      {named && (
        <span className={`hidden w-28 shrink-0 truncate text-xs sm:block ${c.agent ? 'text-ink' : 'text-sub'}`} title={worker || undefined}>
          {first ? worker : <span className="sr-only">{worker}</span>}
        </span>
      )}
      <span className="relative flex min-w-0 flex-1 flex-col justify-center self-stretch sm:flex-row sm:items-center">
        <PageName wsId={wsId} pageId={c.pageId} title={c.pageTitle} hidden={c.hidden} anchor={c.anchor} />
        <span className="truncate text-xs leading-4 text-sub sm:hidden">{[worker, time].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="hidden shrink-0 items-center gap-1 text-xs tabular-nums text-sub sm:flex">
        {ended && <ClockIcon size={13} />}
        {time}
      </span>
      {/* the column is there for every row, so that the times stand under each other */}
      <span className="relative flex w-7 shrink-0 justify-end pointer-coarse:w-9">
        {c.row && mayFree && (
          <RowMenu
            label={t('teamAgents.actions', { title })}
            disabled={free.isPending}
            testId="team-claim-menu"
            groups={[[{ id: 'free', label: t('teamAgents.release'), icon: <RestoreIcon size={16} />, onSelect: () => free.mutate({ rowId: c.pageId }), testId: 'team-claim-release' }]]}
          />
        )}
      </span>
    </li>
  )
}

/**
 * "Suggestions only until 14:05" (docs/adr/2040-*, 2042-*): the agent read flagged content and its edits wait for review.
 * Owners and admins, and the person, lift it for this workspace's content; when the content was elsewhere only the person
 * can (Settings › Connections).
 */
function SuggestOnly({ wsId, connection, state, mayLift, isSelf, person }: { wsId: string; connection: string; state: SuggestOnlyDTO; mayLift: boolean; isSelf: boolean; person: string }) {
  const t = useT()
  const release = useReleaseConnectionHere(wsId)
  const here = state.sourcesHere ?? 0
  return (
    <div className="py-1 pl-[2.875rem] pr-2" data-testid="team-agent-suggest-only">
      <Notice tone="warn">
        <span className="font-medium">{t('teamAgents.suggestOnly', { time: clock(state.until) })}</span>
        <span className="block text-xs leading-relaxed">{t('teamAgents.suggestOnlyTip')}</span>
        {mayLift && here > 0 && (
          <Button size="sm" className="mt-2" busy={release.isPending} onClick={() => release.mutate(connection)} data-testid="team-agent-release">
            {t('teamAgents.releaseHere')}
          </Button>
        )}
        {mayLift && here === 0 && <span className="block text-xs leading-relaxed">{isSelf ? t('teamAgents.releaseElsewhereSelf') : t('teamAgents.releaseElsewhere', { name: person })}</span>}
        {release.isError && <span className="block text-xs text-red-600">{t('teamAgents.releaseFailed')}</span>}
      </Notice>
    </div>
  )
}

/** What one AI did, by day (docs/adr/3223-*). */
const timelineOf = (wsId: string, userId: string, client: string) => `/w/${wsId}/team-agents/${userId}?app=${encodeURIComponent(client)}`

function Agent({ wsId, userId, a, person, isSelf, manager, states }: { wsId: string; userId: string; a: AgentAtWork; person: string; isSelf: boolean; manager: boolean; states?: Record<string, SuggestOnlyDTO> }) {
  const t = useT()
  const did = a.activity
  const only = did && suggestOnlyOf(did.connections, states)
  const today = [
    did?.edits ? t('teamAgents.edits', { count: did.edits }) : null,
    did?.created ? t('teamAgents.created', { count: did.created }) : null,
    did?.suggestions ? t('teamAgents.suggested', { count: did.suggestions }) : null,
    did?.reverted ? t('teamAgents.reverted', { count: did.reverted }) : null,
  ].filter(Boolean)
  const facts = [
    did && did.connections.length === 0 ? t('teamAgents.gone') : null,
    did && did.connections.length > 1 ? t('teamAgents.connectionsOf', { count: did.connections.length }) : null,
    today.length ? `${t('teamAgents.today')} ${today.join(' · ')}` : t('teamAgents.idle'),
  ].filter(Boolean)
  const named = a.claims.some((c) => c.agent)
  return (
    <li data-testid="team-agent" className="[&:not(:first-child)]:mt-3">
      <Link to={timelineOf(wsId, userId, a.client)} className="nd-row" title={t('agentTimeline.open', { name: a.client })} data-testid="team-agent-open">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-hover text-accent">
          <AgentIcon size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[length:var(--nd-row-text)] font-medium leading-5 text-ink">{a.client}</span>
          <span className="text-xs leading-4 text-sub">{facts.join(' · ')}</span>
        </span>
        {did?.lastAt && <span className="shrink-0 self-start pt-0.5 text-xs leading-4 text-sub">{relativeTime(did.lastAt)}</span>}
        <ChevronRightIcon size={14} className="shrink-0 text-sub" />
      </Link>
      {only && <SuggestOnly wsId={wsId} connection={only.key} state={only.state} mayLift={manager || isSelf} isSelf={isSelf} person={person} />}
      {a.suggestions.length > 0 && (
        <>
          <h3 className={PART}>
            {t('teamAgents.waiting')} <span className="tabular-nums">{a.suggestions.length}</span>
          </h3>
          <Rows items={a.suggestions} first={4}>
            {(s: TeamSuggestionDTO) => (
              <li key={s.id} className={`${ROW} relative`} data-testid="team-suggestion">
                <PageName wsId={wsId} pageId={s.pageId} title={s.pageTitle} hidden={s.hidden} anchor={s.anchor} />
                <span className="ml-auto shrink-0 text-xs text-sub">{relativeTime(s.createdAt)}</span>
              </li>
            )}
          </Rows>
        </>
      )}
      {a.claims.length > 0 && (
        <>
          <h3 className={PART}>
            {t('teamAgents.claims')} <span className="tabular-nums">{a.claims.length}</span>
          </h3>
          <Rows items={a.claims} first={6}>
            {(c, i) => (
              <ClaimRow
                key={`${c.pageId}:${c.anchor ?? ''}`}
                wsId={wsId}
                c={c}
                named={named}
                first={i === 0 || a.claims[i - 1].agent !== c.agent}
                mayFree={isSelf || manager}
              />
            )}
          </Rows>
        </>
      )}
      {did && did.recentPages.some((p) => !p.hidden) && (
        <div className="flex flex-wrap items-center gap-x-3 pl-[2.875rem] pr-2 text-xs text-sub">
          <h3>{t('teamAgents.recent')}</h3>
          {did.recentPages
            .filter((p) => !p.hidden)
            .slice(0, 3)
            .map((p) => (
              <Link key={p.pageId} to={`/w/${wsId}/p/${p.pageId}`} className="flex min-h-6 min-w-0 max-w-56 items-center text-ink hover:underline pointer-coarse:min-h-11">
                <span className="truncate">{p.title || t('common.untitled')}</span>
              </Link>
            ))}
        </div>
      )}
    </li>
  )
}

function Person({ wsId, p, isSelf, manager, states }: { wsId: string; p: TeamPersonDTO; isSelf: boolean; manager: boolean; states?: Record<string, SuggestOnlyDTO> }) {
  const t = useT()
  const { busy, resting } = useMemo(() => agentsOfPerson(p, states), [p, states])
  const facts = [
    t('teamAgents.agentsOf', { count: busy.length + resting.length }),
    p.claims.length ? `${t('teamAgents.claims')} ${p.claims.length}` : null,
    p.suggestions.length ? `${t('teamAgents.waiting')} ${p.suggestions.length}` : null,
  ].filter(Boolean)
  return (
    <section data-testid="team-person" aria-label={p.name}>
      <div className="mb-1.5 flex items-center gap-2.5 px-2">
        <WorkspaceAvatar name={p.name || '?'} size={28} />
        <h2 className="min-w-0 truncate text-base font-semibold text-ink">{p.name}</h2>
        <span className="ml-auto shrink-0 text-xs tabular-nums text-sub">{facts.join(' · ')}</span>
      </div>
      <div className="nd-panel">
        {busy.length > 0 && (
          <ul>
            {busy.map((a) => (
              <Agent key={a.client} wsId={wsId} userId={p.userId} a={a} person={p.name} isSelf={isSelf} manager={manager} states={states} />
            ))}
          </ul>
        )}
        {resting.length > 0 && <p className={`px-2 py-1.5 text-xs leading-relaxed text-sub ${busy.length ? 'mt-2' : ''}`}>
            {t('teamAgents.restingAre')}{' '}
            {resting.map((name, i) => (
              <span key={name}>
                {i > 0 && ', '}
                <Link to={timelineOf(wsId, p.userId, name)} className="text-ink hover:underline" title={t('agentTimeline.open', { name })} data-testid="team-agent-open">
                  {name}
                </Link>
              </span>
            ))}
          </p>}
      </div>
    </section>
  )
}

function Totals({ d }: { d: TeamAgentsDTO }) {
  const t = useT()
  const [help, setHelp] = useState(false)
  return (
    <div className="px-2">
      <p className="flex items-center gap-1 text-sm text-ink" data-testid="team-totals">
        {t('teamAgents.totals', { claims: d.totals.claims, open: d.totals.openSuggestions, edits: d.totals.edits })}
        <HelpButton open={help} onToggle={() => setHelp((v) => !v)} about={t('teamAgents.title')} />
      </p>
      {help && <p className="mt-1 text-sm leading-relaxed text-sub">{t('teamAgents.subtitle')}</p>}
    </div>
  )
}

/** What was opened and looked at belongs to one visit of one workspace. */
export function TeamAgentsView() {
  const ws = useParams().wsId ?? ''
  const rules = useSearchParams()[0].get('view') === 'rules'
  return rules ? <LearnedRules key={ws} ws={ws} /> : <TeamAgents key={ws} ws={ws} />
}

/** What goes on now, and what was learned from corrections (docs/adr/3225-*). */
function Views({ view }: { view: 'now' | 'rules' }) {
  const t = useT()
  const setParams = useSearchParams()[1]
  return (
    <div data-testid="team-views">
      <Segmented
        label={t('agentRules.view')}
        value={view}
        onChange={(v) => setParams(v === 'rules' ? { view: v } : {}, { replace: true })}
        options={[
          { value: 'now', label: t('agentRules.viewNow') },
          { value: 'rules', label: t('agentRules.viewRules') },
        ]}
      />
    </div>
  )
}

function LearnedRules({ ws }: { ws: string }) {
  const t = useT()
  return (
    <Screen title={t('teamAgents.title')}>
      <Views view="rules" />
      <AgentRules wsId={ws} />
    </Screen>
  )
}

function TeamAgents({ ws }: { ws: string }) {
  const t = useT()
  // "today" in the viewer's time zone; recomputed when the page is opened again
  const since = useMemo(() => startOfToday(), [])
  const board = useTeamAgents(ws, since)
  const d = board.data
  const role = useWorkspaces().data?.find((w) => w.id === ws)?.role
  const manager = role === 'owner' || role === 'admin'
  const meId = useMe().data?.id
  // my own first: those are the ones I direct
  const people = useMemo(() => (d ? [...withoutOld(d)] : []).sort((a, b) => Number(b.userId === meId) - Number(a.userId === meId)), [d, meId])
  // the list the sidebar's number comes from: not asked for again
  const threads = useThreads(ws).data
  const asked = threads?.questions ?? [] // absent when there are none
  useAskedNow(qkTeamAgents.board(ws, since), threads && asked, d && (d.runs ?? []))
  // Which lines are open, and the results looked at: these stay as they are until the screen is left (docs/adr/3163-*).
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [looked, setLooked] = useState<ReadonlyMap<string, TeamRunDTO>>(new Map())
  const runs = withLooked(d?.runs ?? [], looked) // absent while an older server answers
  // the order of an open goal's tasks, when it is wider than the column (45rem)
  const needs = useMemo(() => spreadOf((d?.runs ?? []).filter((r) => open.has(r.id))), [d, open])
  const spread = needs > 720 ? needs : undefined
  const show = (r: TeamRunDTO, on: boolean) => {
    setOpen((v) => {
      const next = new Set(v)
      if (on) next.add(r.id)
      else next.delete(r.id)
      return next
    })
    if (!on || !r.unseen || looked.has(r.id)) return
    setLooked((m) => new Map(m).set(r.id, r))
    markRunSeen(r.id)
  }
  const stops = waitingStops(runs, asked, d?.suggestOnly, meId, looked)
  const been = useRef(new Set<string>())
  const [at, setAt] = useState<{ key: string } | null>(null)
  const goNext = () => {
    const stop = nextStop(stops, been.current)
    if (!stop) return false
    const r = 'run' in stop ? runs.find((x) => x.id === stop.run) : undefined
    if (r) show(r, true)
    setAt({ key: stopKey(stop) })
    return true
  }
  useCommand('team.next', goNext, () => stops.length > 0)
  useShortcutKeys() // the reader's own key, when they change it
  const nextKey = shortcutLabel('team.next')
  useEffect(() => {
    if (!at) return
    const el = document.querySelector<HTMLElement>(`[data-stop="${CSS.escape(at.key)}"]`)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'start' })
  }, [at])
  // the viewer's sample page here, which carries the example agent's suggestions (docs/adr/2388-*)
  const sample = samplePageOf(useOnboarding(), ws)

  return (
    <Screen
      title={t('teamAgents.title')}
      width={d && d.people.length > 1 ? 'xl' : 'md'}
      spread={!!spread}
      actions={
        stops.length > 0 && (
          <Button variant="quiet" size="sm" onClick={goNext} title={t('teamRuns.nextLong')} data-testid="team-next">
            {t('teamRuns.next')}
            <span className="tabular-nums text-sub">{stops.length}</span>
            {nextKey && <kbd className="rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium pointer-coarse:hidden">{nextKey}</kbd>}
          </Button>
        )
      }
    >
      <Views view="now" />
      {board.isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : !d || d.people.length === 0 ? (
        // what shows up here once an agent is connected, and the way to connect one (docs/adr/2380-*)
        <div data-testid="team-agents-empty">
          <EmptyState
            icon={<AgentIcon size={20} />}
            title={t('teamAgents.empty')}
            hint={t('teamAgents.emptyNext')}
            action={
              <div className="flex flex-col items-center gap-1">
                <Link to={AI_CONNECT_PATH} className={buttonClass('primary')} data-testid="agents-empty-connect">
                  {t('getStarted.item.ai')}
                </Link>
                {sample && (
                  <Link to={`/w/${ws}/p/${sample}`} className={buttonClass('quiet')} data-testid="agents-empty-sample">
                    {t('getStarted.sampleOpen')}
                  </Link>
                )}
              </div>
            }
          />
        </div>
      ) : (
        <>
          <TeamRuns
            wsId={ws}
            runs={runs}
            questions={asked}
            held={d.suggestOnly}
            open={open}
            looked={looked}
            spread={spread}
            onToggle={(r) => show(r, !open.has(r.id))}
            notice={(r) => {
              const state = r.connection ? d.suggestOnly?.[r.connection] : undefined
              return state && <SuggestOnly wsId={ws} connection={r.connection!} state={state} mayLift={manager || r.userId === meId} isSelf={r.userId === meId} person={r.person} />
            }}
          />
          {/* asked somewhere else than on a task of a run */}
          <OpenQuestions key={ws} wsId={ws} questions={questionsByRun(asked, runs).rest} />
          <div className="flex flex-col gap-1">
            <Totals d={d} />
            <OldSuggestions key={`old:${ws}`} wsId={ws} count={d.totals.oldSuggestions ?? 0} />
          </div>
          <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-6 ${people.length > 1 ? 'min-[1700px]:grid-cols-[repeat(2,minmax(0,1fr))]' : ''}`}>
            {people.map((p) => (
              <Person key={p.userId} wsId={ws} p={p} isSelf={!!meId && meId === p.userId} manager={manager} states={d.suggestOnly} />
            ))}
          </div>
        </>
      )}
    </Screen>
  )
}
