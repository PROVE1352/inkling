import { lazy, Suspense, useMemo, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { flowStateOf } from '@inkling/shared'
import type { OpenQuestionDTO, SuggestOnlyDTO, TaskState, TeamRunDTO, TeamRunTaskDTO } from '@inkling/shared'
import { AgentIcon, CheckIcon, ChevronRightIcon, ClockIcon, MessageIcon, WarningIcon } from '../components/Icons'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import type { FlowTask } from '../components/flow/FlowCard'
import { useQuestionList } from '../components/comments/OpenQuestions'
import { Group } from '../components/ui/Group'
import { fmtDate, useT, type TKey } from '../i18n'
import { reloadOnceForStaleChunk } from '../lib/pwa'
import { claimLeft, useClaimClock, workerName } from '../lib/rowClaim'
import { needTitle, questionsByRun, runNeed, sortRuns } from '../lib/teamRuns'
import { relativeTime } from '../lib/time'
import { useIsPhone } from '../lib/useMediaQuery'

// Team agents, first of all (docs/adr/3130-*): one line for each goal agents are at work on. Whose it is, what is left, and
// when it waits for somebody, why. Pressed, the questions to the reader, to be answered there, and the tasks that say something.

const AMBER = 'text-amber-700 dark:text-amber-400'
const RED = 'text-red-600 dark:text-red-400'
const STATE: Record<TaskState, { key: TKey; tone: string }> = {
  todo: { key: 'teamRuns.todo', tone: 'text-sub' },
  doing: { key: 'teamRuns.doing', tone: 'text-sub' },
  blocked: { key: 'teamRuns.blocked', tone: RED },
  review: { key: 'teamRuns.review', tone: 'text-sub' },
  done: { key: 'teamRuns.done', tone: 'text-sub' },
}

/** A number that somebody has to look at. On a phone the icon stands for the word. */
function Mark({ icon, tone, word, count, testId }: { icon: ReactNode; tone: string; word: string; count: number; testId: string }) {
  if (!count) return null
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium tabular-nums ${tone}`} title={`${word} ${count}`} data-testid={testId}>
      {icon}
      <span className="sr-only sm:not-sr-only">{word}</span>
      {count}
    </span>
  )
}

function Task({ wsId, x }: { wsId: string; x: TeamRunTaskDTO }) {
  const t = useT()
  const clock = useClaimClock()
  const c = x.claim
  const left = c && claimLeft(c, clock)
  const worker = c ? workerName(c.agent, c.run) || c.client || '' : ''
  const time = c && left ? (left.ended ? t('teamAgents.claimEnded', { time: fmtDate(c.expiresAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) }) : t('teamAgents.claimLeft', { min: left.minutes })) : ''
  const who = [worker, time].filter(Boolean).join(' · ')
  return (
    <li className="nd-row nd-row-press relative py-0.5! pl-[2.875rem]!" data-testid="team-run-task" data-state={x.state}>
      {x.answered ? (
        <span className="w-14 shrink-0 text-xs text-sub" title={t('teamRuns.answeredTip')}>
          {t('teamRuns.answered')}
        </span>
      ) : (
        <span className={`w-14 shrink-0 text-xs ${STATE[x.state].tone}`}>{t(STATE[x.state].key)}</span>
      )}
      <span className="flex min-w-0 flex-1 flex-col justify-center sm:flex-row sm:items-center sm:justify-start sm:gap-3">
        <Link to={`/w/${wsId}/p/${x.id}`} className="nd-row-main static! sm:flex-1" title={x.title || t('common.untitled')}>
          <span className="truncate">{x.title || t('common.untitled')}</span>
        </Link>
        {who && (
          <span className="flex min-w-0 shrink-0 items-center gap-1 text-xs leading-4 tabular-nums text-sub">
            {left?.ended && <ClockIcon size={13} className="shrink-0" />}
            <span className="truncate">{who}</span>
          </span>
        )}
      </span>
      <Mark icon={<MessageIcon size={13} />} tone={AMBER} word={t('teamRuns.questions')} count={x.questions} testId="team-run-task-question" />
    </li>
  )
}

// drawn only when a goal is opened whose tasks have an order
const FlowGraph = lazy(() => import('../components/flow/FlowGraph').then((m) => ({ default: m.FlowGraph }), reloadOnceForStaleChunk))
const FlowList = lazy(() => import('../components/flow/FlowList').then((m) => ({ default: m.FlowList }), reloadOnceForStaleChunk))

/** The tasks of a goal in their order (docs/adr/3175-*), in the look of the flow on a board. */
function RunFlow({ wsId, flow }: { wsId: string; flow: NonNullable<TeamRunDTO['flow']> }) {
  const navigate = useNavigate()
  const phone = useIsPhone()
  const t = useT()
  const tasks = useMemo<FlowTask[]>(() => {
    // counted by the server: a task may wait for one outside of the goal, which is not in the picture
    // answered: its agent can go on with it, as with one that can start
    return flow.map((x) => ({ ...x, waitsFor: x.waitsFor ?? 0, ...(x.answered ? { state: 'ready', word: t('teamRuns.answered') } : { state: flowStateOf(x.state, x.waitsFor ?? 0) }) }))
  }, [flow, t])
  const Picture = phone ? FlowList : FlowGraph
  return (
    <div className="py-2 pl-3 pr-2 sm:pl-[2.875rem]" data-testid="team-run-flow">
      <Suspense fallback={null}>
        <Picture bare tasks={tasks} onOpen={(id) => navigate(`/w/${wsId}/p/${id}`)} />
      </Suspense>
    </div>
  )
}

function Run({
  wsId,
  r,
  mine,
  held,
  notice,
  open,
  isNew,
  onToggle,
}: {
  wsId: string
  r: TeamRunDTO
  mine: OpenQuestionDTO[]
  held?: Record<string, SuggestOnlyDTO>
  notice: ReactNode
  open: boolean
  /** A result the reader has not looked at yet. */
  isNew: boolean
  onToggle: () => void
}) {
  const t = useT()
  const { rows: asked, list } = useQuestionList(wsId, mine)
  // answered here a moment ago: the server's numbers say so with the next reading
  const answered = asked.filter((x) => x.answered && r.asked.includes(x.q.threadId)).map((x) => x.q.pageId)
  const need = runNeed({ ...r, questions: r.questions - answered.length, asked: r.asked.slice(answered.length) }, held)
  const facts = [
    r.done ? t('teamRuns.closed') : !r.tasks ? t('teamRuns.noTasks') : r.left ? t('teamRuns.left', { count: r.left }) : t('teamRuns.allDone'),
    relativeTime(r.lastAt),
  ].filter(Boolean)
  // what stands in the picture is not said again under it
  const rest = r.shown.filter((x) => !r.flow?.some((f) => f.id === x.id))
  const why = need === 'asked' ? (asked.find((x) => !x.answered)?.q.text ?? '') : need === 'held' ? t('teamRuns.held') : needTitle(r, need)
  return (
    <li data-testid="team-run" data-need={need ?? undefined} data-unseen={isNew || undefined}>
      <button type="button" aria-expanded={open} onClick={onToggle} className="nd-row nd-row-press scroll-mt-4" data-stop={r.id}>
        {r.done ? (
          <span className={`grid size-7 shrink-0 place-items-center rounded-md bg-hover ${isNew ? 'text-green-700 dark:text-green-400' : 'text-sub'}`}>
            <CheckIcon size={16} />
          </span>
        ) : (
          <WorkspaceAvatar name={r.person || '?'} size={28} />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={`truncate ${r.done && !isNew ? 'text-sub' : 'font-medium text-ink'}`}>{r.title || t('common.untitled')}</span>
          <span className="truncate text-xs leading-4 tabular-nums text-sub">
            {r.person}
            {r.client && <span className="hidden sm:inline"> · {r.client}</span>} · {facts.join(' · ')}
          </span>
          {why && !open && (
            <span className={`truncate text-xs leading-4 ${need === 'asked' || need === 'asks' || need === 'held' ? AMBER : need === 'blocked' ? RED : 'text-sub'}`} data-testid="team-run-why">
              {why}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2.5">
          {isNew && (
            <span className="text-xs font-medium text-green-700 dark:text-green-400" data-testid="team-run-unseen">
              {t('teamRuns.unseen')}
            </span>
          )}
          <Mark icon={<MessageIcon size={14} />} tone={AMBER} word={t('teamRuns.questions')} count={r.questions - answered.length} testId="team-run-questions" />
          <Mark icon={<WarningIcon size={14} />} tone={RED} word={t('teamRuns.blocked')} count={r.blocked} testId="team-run-blocked" />
          <Mark icon={<MessageIcon size={14} />} tone="text-sub" word={t('teamRuns.answered')} count={r.answered ?? 0} testId="team-run-answered" />
          <Mark icon={<ClockIcon size={14} />} tone="text-sub" word={t('teamRuns.stopped')} count={r.stopped} testId="team-run-stopped" />
        </span>
        <span className="nd-chevron shrink-0 text-sub" data-open={open}>
          <ChevronRightIcon size={14} />
        </span>
      </button>
      {open && (
        <div className="pb-2" data-testid="team-run-open">
          {need === 'held' && notice}
          {asked.length > 0 && <div className="max-w-3xl pl-9">{list}</div>}
          {r.flow && <RunFlow wsId={wsId} flow={r.flow} />}
          {rest.length > 0 && (
            <ul>
              {rest.map((x) => (
                <Task key={x.id} wsId={wsId} x={{ ...x, questions: Math.max(0, x.questions - answered.filter((id) => id === x.id).length) }} />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 pl-[2.875rem] pr-2 text-xs text-sub">
            <Link to={`/w/${wsId}/p/${r.id}`} className={`flex min-h-7 items-center tabular-nums hover:underline pointer-coarse:min-h-11 ${r.done ? 'text-ink' : 'hover:text-ink'}`}>
              {r.done ? t('teamRuns.openResult') : r.taskId}
            </Link>
            {r.tasks > 0 && <span className="tabular-nums">{t('teamRuns.progress', { tasks: r.tasks, done: r.tasks - r.left })}</span>}
            <Link to={`/w/${wsId}/p/${r.boardId}`} className="ml-auto flex min-h-7 items-center text-ink hover:underline pointer-coarse:min-h-11">
              {t('teamRuns.openBoard')}
            </Link>
          </div>
        </div>
      )}
    </li>
  )
}

export function TeamRuns({
  wsId,
  runs,
  questions,
  held,
  notice,
  open,
  looked,
  spread,
  onToggle,
}: {
  wsId: string
  /** The width the open goals need (spreadOf), when that is more than the column. */
  spread?: number
  runs: TeamRunDTO[]
  /** The questions that wait for the reader, in the workspace. */
  questions: OpenQuestionDTO[]
  held?: Record<string, SuggestOnlyDTO>
  /** The way to lift "suggestions only" from the agent of a run. */
  notice: (r: TeamRunDTO) => ReactNode
  /** Which lines are open. */
  open: ReadonlySet<string>
  /** Results opened during this visit. */
  looked: ReadonlyMap<string, TeamRunDTO>
  onToggle: (r: TeamRunDTO) => void
}) {
  const t = useT()
  const { of } = questionsByRun(questions, runs)
  if (!runs.length) return null
  return (
    <Group
      testId="team-runs"
      spread={spread}
      title={
        <span className="flex items-center gap-1.5">
          <AgentIcon size={14} />
          {t('teamRuns.title')}
        </span>
      }
      count={runs.filter((r) => !r.done).length || undefined}
    >
      <ul className="flex flex-col gap-0.5">
        {sortRuns(runs, held, looked).map((r) => (
          <Run
            key={r.id}
            wsId={wsId}
            r={r}
            mine={of.get(r.id) ?? []}
            held={held}
            notice={notice(r)}
            open={open.has(r.id)}
            isNew={!!r.unseen && !looked.has(r.id)}
            onToggle={() => onToggle(r)}
          />
        ))}
      </ul>
    </Group>
  )
}
