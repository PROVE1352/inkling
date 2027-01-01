import { memo } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { FlowState, RowClaimDTO } from '@inkling/shared'
import { fmtDate, useT, type TKey } from '../../i18n'
import { claimLeft, useClaimClock, workerName } from '../../lib/rowClaim'
import { relativeTime } from '../../lib/time'
import { CheckIcon, ClockIcon, MessageIcon, WarningIcon } from '../Icons'
import { WorkspaceAvatar } from '../WorkspaceAvatar'

/** A task as the flow shows it: only what the server has written down (docs/adr/3174-*). */
export interface FlowTask {
  id: string
  title: string
  state: FlowState
  /** What the board calls this state; our own word when absent. */
  word?: string
  /** Rows before it that are not done. */
  waitsFor: number
  after: readonly string[]
  claim?: Pick<RowClaimDTO, 'agent' | 'run' | 'client' | 'person' | 'expiresAt' | 'ended'>
  /** Assigned; `agent`: to an AI of this person. */
  person?: { name: string; agent?: boolean }
  questions?: number
  /** The last change of the row. */
  changedAt?: string
  /** What shows that it is done, as somebody wrote it. */
  evidence?: string
}

export const FLOW_WORD: Record<FlowState, TKey> = {
  doing: 'flow.doing',
  ready: 'flow.ready',
  waiting: 'flow.waiting',
  blocked: 'flow.blocked',
  review: 'flow.review',
  done: 'flow.done',
}
const RED = 'text-red-600 dark:text-red-400'

export function FlowMark({ state }: { state: FlowState }) {
  if (state === 'blocked') return <WarningIcon size={13} className={`shrink-0 ${RED}`} />
  if (state === 'done') return <CheckIcon size={13} className="shrink-0 text-sub" />
  return <span className="nd-flow-dot" data-state={state} aria-hidden />
}

const TONE: Record<FlowState, string> = { doing: 'text-accent font-medium', ready: 'text-ink font-medium', waiting: 'text-sub', blocked: `${RED} font-medium`, review: 'text-ink', done: 'text-sub' }

/** On a card a claim that ran out says so in the place of "in progress", which is not true any more; its other end has the name. */
const stoppedOn = (task: FlowTask, card: boolean, clock: number) => card && task.state === 'doing' && !!task.claim && claimLeft(task.claim, clock).ended
const endedAt = (c: { expiresAt: string }) => fmtDate(c.expiresAt, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function StateLine({ task, card = false }: { task: FlowTask; card?: boolean }) {
  const t = useT()
  const clock = useClaimClock()
  if (stoppedOn(task, card, clock))
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-sub">
        <ClockIcon size={13} className="shrink-0" />
        {t('teamAgents.claimEnded', { time: endedAt(task.claim!) })}
      </span>
    )
  return (
    <span className={`flex shrink-0 items-center gap-1.5 ${TONE[task.state]}`}>
      <FlowMark state={task.state} />
      {task.state === 'waiting' ? t('flow.waitsFor', { count: task.waitsFor }) : (task.word ?? t(FLOW_WORD[task.state]))}
    </span>
  )
}

/**
 * Whose agent has it and until when, or when it stopped; else the person it is given to, and for a task that is said to go on while
 * nobody has it in hand, when it was last changed. `card`: the room is narrow, and the name of the AI matters more than its minutes.
 */
export function Who({ task, card = false }: { task: FlowTask; card?: boolean }) {
  const t = useT()
  const clock = useClaimClock()
  const c = task.claim
  if (task.state === 'done') return null
  if (!c) {
    const quiet = task.state === 'doing' && task.changedAt ? relativeTime(task.changedAt) : ''
    if (!task.person && !quiet) return null
    const name = task.person?.name ?? ''
    const label = task.person?.agent ? t('rowClaim.of', { name }) : name
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-sub" title={[label, quiet && t('flow.changed', { time: quiet })].filter(Boolean).join(' · ')}>
        {name && <WorkspaceAvatar name={name} size={16} />}
        {name && <span className="truncate">{label}</span>}
        {quiet && <span className="shrink-0 tabular-nums">{quiet}</span>}
      </span>
    )
  }
  const { ended, minutes } = claimLeft(c, clock)
  const time = ended ? t('teamAgents.claimEnded', { time: endedAt(c) }) : t('teamAgents.claimLeft', { min: minutes })
  const client = c.client ?? t('rowClaim.agent')
  const said = stoppedOn(task, card, clock)
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sub" data-testid="flow-claim" data-ended={ended || undefined} title={[c.person, client, workerName(c.agent, c.run), time].filter(Boolean).join(' · ')}>
      {ended && !said ? <ClockIcon size={13} className="shrink-0" /> : c.person && <WorkspaceAvatar name={c.person} size={16} />}
      {/* on a card the time goes to a second line, which is not shown, before a letter of the name is cut */}
      <span className={card ? 'flex h-4 min-w-0 flex-wrap justify-end gap-x-1.5 overflow-hidden' : 'contents'}>
        <span className="min-w-0 max-w-full truncate">{client}</span>
        {!said && <span className="shrink-0 tabular-nums">{ended ? time : t('flow.minutes', { min: minutes })}</span>}
      </span>
    </span>
  )
}

export function Asked({ count }: { count?: number }) {
  const t = useT()
  if (!count) return null
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-amber-700 dark:text-amber-400" title={t('questions.onRow', { count })}>
      <MessageIcon size={13} />
      {count}
    </span>
  )
}

export const FlowCard = memo(function FlowCard({
  task,
  x,
  y,
  w,
  h,
  dim,
  over,
  from,
  onOpen,
  onLook,
  onPull,
}: {
  task: FlowTask
  /** Its place in the picture; without one it stands in a row of cards. */
  x?: number
  y?: number
  w: number
  h: number
  dim: boolean
  /** A line is held over it. */
  over: boolean
  /** The line that is held comes from it. */
  from: boolean
  onOpen: (id: string) => void
  onLook: (id: string | null) => void
  /** Omitted where the order cannot be changed. */
  onPull?: (e: ReactPointerEvent<HTMLElement>, id: string) => void
}) {
  const t = useT()
  const title = task.title || t('common.untitled')
  return (
    <div
      className="nd-flow-item"
      data-flow-id={task.id}
      data-dim={dim || undefined}
      data-over={over || undefined}
      data-from={from || undefined}
      style={{ width: w, height: h, ...(x === undefined ? {} : { position: 'absolute' as const, left: x, top: y }) }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && onLook(task.id)}
      onPointerLeave={() => onLook(null)}
    >
      <button
        type="button"
        className="nd-card nd-flow-card"
        data-state={task.state}
        title={task.state === 'done' && task.evidence ? `${title}\n${t('flow.evidence')}: ${task.evidence}` : title}
        onClick={() => onOpen(task.id)}
        onFocus={(e) => e.target.matches(':focus-visible') && onLook(task.id)}
        onBlur={() => onLook(null)}
      >
        <span className="nd-flow-title text-[length:var(--nd-row-text)] font-medium leading-snug">{title}</span>
        <span className="flex w-full min-w-0 items-center gap-2 text-xs leading-4">
          <StateLine task={task} card />
          <span className="ml-auto flex min-w-0 items-center gap-2">
            <Asked count={task.questions} />
            <Who task={task} card />
          </span>
        </span>
      </button>
      {onPull && <span className="nd-flow-handle" data-testid="flow-handle" aria-hidden title={t('flow.pull')} onPointerDown={(e) => onPull(e, task.id)} />}
    </div>
  )
})
