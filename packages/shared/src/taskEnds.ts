import { z } from 'zod'

// ---------------------------------------------------------------------------
// Why a worker gave a task back (docs/adr/3220-*)
// ---------------------------------------------------------------------------

export const TASK_OUTCOMES = ['done', 'failed', 'not_needed'] as const
export const taskOutcomeSchema = z.enum(TASK_OUTCOMES)
export type TaskOutcome = z.infer<typeof taskOutcomeSchema>

/** Whom it is told: who put the task there (`asked`), or an agent with a task before or after it in its hands (`joined`). */
export interface TaskEndDTO {
  outcome: TaskOutcome
  why: 'asked' | 'joined'
}

/** As kept with a notification of the type task_ended, in place of an excerpt. */
export const taskEndText = (e: TaskEndDTO): string => `${e.outcome} ${e.why}`
export function taskEndOf(text: string | null | undefined): TaskEndDTO | null {
  const [outcome, why] = (text ?? '').split(' ')
  const o = taskOutcomeSchema.safeParse(outcome)
  return o.success && (why === 'asked' || why === 'joined') ? { outcome: o.data, why } : null
}
