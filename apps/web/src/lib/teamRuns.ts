import type { OpenQuestionDTO, SuggestOnlyDTO, TeamRunDTO } from '@inkling/shared'
import { planFlow } from './flowLayout'

/** Around the picture of a flow, in the card of the goals (pages/TeamRuns.tsx): its own ground, what stands left of it, the card. */
const AROUND_PX = 108
/** How wide the card of the goals has to be to show the order of these without moving it sideways. 0: none has an order. */
export const spreadOf = (runs: Pick<TeamRunDTO, 'flow'>[]): number => Math.max(0, ...runs.map((r) => (r.flow ? planFlow(r.flow).width + AROUND_PX : 0)))

/** Why a run waits for a person: a question to the reader, an agent held back after flagged text, a blocked task, somebody else's question, a worker that stopped. */
export type RunNeed = 'asked' | 'held' | 'blocked' | 'asks' | 'stopped'

export function runNeed(r: TeamRunDTO, held: Record<string, SuggestOnlyDTO> | undefined): RunNeed | null {
  if (r.done) return null
  if (r.asked.length) return 'asked'
  if (r.connection && held?.[r.connection]) return 'held'
  if (r.blocked) return 'blocked'
  if (r.questions) return 'asks'
  return r.stopped ? 'stopped' : null
}

/**
 * What asks the reader, what stands still, results the reader has not looked at, what goes on, what is closed; the latest first in each.
 * `looked`: results opened during this visit. They keep their place until the screen is left.
 */
export function sortRuns(runs: TeamRunDTO[], held: Record<string, SuggestOnlyDTO> | undefined, looked?: ReadonlyMap<string, unknown>): TeamRunDTO[] {
  const rank = (r: TeamRunDTO) => {
    const need = runNeed(r, held)
    return need === 'asked' ? 0 : need ? 1 : r.done ? (r.unseen || looked?.has(r.id) ? 2 : 4) : 3
  }
  return [...runs].sort((a, b) => rank(a) - rank(b) || b.lastAt.localeCompare(a.lastAt))
}

/** The server's runs, and those looked at during this visit that it does not send any more (closed before today). */
export function withLooked(runs: TeamRunDTO[], looked: ReadonlyMap<string, TeamRunDTO>): TeamRunDTO[] {
  const there = new Set(runs.map((r) => r.id))
  return looked.size ? [...runs, ...[...looked.values()].filter((r) => !there.has(r.id))] : runs
}

/** Something that waits for the reader: a run (its row's id), or a question of no run (its thread's). */
export type Stop = { run: string } | { question: string }
export const stopKey = (s: Stop): string => ('run' in s ? s.run : s.question)

/**
 * What waits for the reader, in the order to go through it (docs/adr/3163-*): questions, then the reader's own runs that stand still,
 * then results of their agents they have not looked at. A colleague's run that is stuck is that colleague's.
 */
export function waitingStops(runs: TeamRunDTO[], questions: OpenQuestionDTO[], held: Record<string, SuggestOnlyDTO> | undefined, meId: string | undefined, looked: ReadonlyMap<string, unknown>): Stop[] {
  const sorted = sortRuns(runs, held, looked)
  const { of, rest } = questionsByRun(questions, runs)
  const asks = sorted.filter((r) => of.has(r.id))
  const stuck = sorted.filter((r) => {
    const need = runNeed(r, held)
    return !of.has(r.id) && r.userId === meId && (need === 'held' || need === 'blocked' || need === 'stopped')
  })
  const results = sorted.filter((r) => !of.has(r.id) && r.unseen && !looked.has(r.id))
  return [...asks.map((r) => ({ run: r.id })), ...rest.map((q) => ({ question: q.threadId })), ...[...stuck, ...results].map((r) => ({ run: r.id }))]
}

/** The first that was not opened in this round; when all were, a new round begins. `been` is changed. */
export function nextStop(stops: Stop[], been: Set<string>): Stop | undefined {
  let next = stops.find((s) => !been.has(stopKey(s)))
  if (!next) {
    been.clear()
    next = stops[0]
  }
  if (next) been.add(stopKey(next))
  return next
}

/** The task that a run's line names: the first that is why it waits. */
export function needTitle(r: TeamRunDTO, need: RunNeed | null): string {
  const t = need === 'blocked' ? r.shown.find((x) => x.state === 'blocked' && !x.answered) : need === 'asks' ? r.shown.find((x) => x.questions) : need === 'stopped' ? r.shown.find((x) => x.claim?.ended) : undefined
  return t && t.id !== r.id ? t.title : ''
}

/** The reader's questions by run, and those of no run. */
export function questionsByRun(questions: OpenQuestionDTO[], runs: TeamRunDTO[]): { of: Map<string, OpenQuestionDTO[]>; rest: OpenQuestionDTO[] } {
  const runOf = new Map(runs.flatMap((r) => r.asked.map((id) => [id, r.id] as const)))
  const of = new Map<string, OpenQuestionDTO[]>()
  const rest: OpenQuestionDTO[] = []
  for (const q of questions) {
    const run = runOf.get(q.threadId)
    if (run) of.set(run, [...(of.get(run) ?? []), q])
    else rest.push(q)
  }
  return { of, rest }
}
