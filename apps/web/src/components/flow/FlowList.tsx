import { useMemo } from 'react'
import { useT } from '../../i18n'
import { planFlow } from '../../lib/flowLayout'
import { withTaken } from '../../lib/flowTaken'
import { useClaimClock } from '../../lib/rowClaim'
import { Asked, StateLine, Who, type FlowTask } from './FlowCard'
import './flow.css'

/** The flow on a phone: the stages under each other, and what each task still waits for by name. */
export function FlowList({ tasks: given, onOpen, bare = false }: { tasks: FlowTask[]; onOpen: (id: string) => void; bare?: boolean }) {
  const t = useT()
  const clock = useClaimClock()
  const tasks = useMemo(() => withTaken(given, t('flow.taken'), clock), [given, t, clock])
  const plan = useMemo(() => planFlow(tasks), [tasks])
  const byId = new Map(tasks.map((x) => [x.id, x]))
  const row = (id: string) => {
    const x = byId.get(id)!
    const waits = x.state === 'waiting' ? x.after.flatMap((a) => byId.get(a) ?? []).filter((a) => a.state !== 'done') : []
    return (
      <li key={id} data-flow-id={id}>
        <button type="button" className="nd-card nd-flow-card" data-state={x.state} onClick={() => onOpen(id)}>
          <span className="nd-flow-title line-clamp-2 text-[length:var(--nd-row-text)] font-medium leading-snug [overflow-wrap:anywhere]">{x.title || t('common.untitled')}</span>
          <span className="flex w-full min-w-0 items-center gap-2 text-xs leading-4">
            {waits.length ? (
              <span className="flex min-w-0 items-center gap-1.5 text-sub">
                <span className="nd-flow-dot" data-state="waiting" aria-hidden />
                <span className="truncate">{t('flow.waitsForNames', { names: waits.map((a) => a.title || t('common.untitled')).join(', ') })}</span>
              </span>
            ) : (
              <StateLine task={x} />
            )}
            <span className="ml-auto flex min-w-0 items-center gap-2">
              <Asked count={x.questions} />
              <Who task={x} />
            </span>
          </span>
        </button>
      </li>
    )
  }
  const part = (key: string, title: string, ids: string[]) => (
    <section key={key} className="mb-3">
      <div className="nd-label px-0!">
        {title} <span className="tabular-nums">{ids.length}</span>
      </div>
      <ul className="nd-flow flex flex-col gap-1.5 p-1.5">{ids.map(row)}</ul>
    </section>
  )
  return (
    <div data-testid="flow-list">
      {plan.stages.map((ids, i) => part(`s${i}`, t('flow.stage', { n: i + 1 }), ids))}
      {!bare && plan.loose.length > 0 && part('loose', t('flow.loose'), plan.loose)}
    </div>
  )
}
