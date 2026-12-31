import { taskStateOf, BOARD_DECISION_FIELD } from './agentBoard'
import type { TaskState } from './agentBoard'
import type { CollectionField } from './index'

// ---------------------------------------------------------------------------
// What comes before what (docs/adr/3172-* .. 3175-*)
// ---------------------------------------------------------------------------

/** The collection's "Comes after" field: a relation to itself marked comesAfter (at most one). */
export function comesAfterField(fields: CollectionField[], collectionId?: string): CollectionField | null {
  return fields.find((f) => f.type === 'relation' && f.relation?.comesAfter === true && (!collectionId || f.relation.targetPageId === collectionId)) ?? null
}

/** The first select one of whose options means done: the status, as on a board of tasks. */
export function doneSelect(fields: CollectionField[]): CollectionField | null {
  return fields.find((f) => f.type === 'select' && f.options?.some((o) => taskStateOf(o) === 'done')) ?? null
}

export interface TaskFlow {
  status: CollectionField
  after: CollectionField
  /** Rows with a value here and no status are decisions, not tasks (docs/adr/3132-*). */
  decision: CollectionField | null
}

/** Null for a database whose rows have no order, or no status that says when one is done. */
export function taskFlowOf(fields: CollectionField[], collectionId?: string): TaskFlow | null {
  const after = comesAfterField(fields, collectionId)
  const status = doneSelect(fields)
  return after && status ? { status, after, decision: fields.find((f) => f.id === BOARD_DECISION_FIELD && f.type === 'text') ?? null } : null
}

/** Ids of the options that mean this. */
export const optionsOfState = (status: CollectionField, state: TaskState): string[] => (status.options ?? []).filter((o) => taskStateOf(o) === state).map((o) => o.id)

/** The state of a row; no status, or an option that is gone, is a task to do. */
export const stateOfRow = (props: Record<string, unknown>, status: CollectionField): TaskState => taskStateOf(status.options?.find((o) => o.id === props[status.id]))

export const isDecisionRow = (props: Record<string, unknown>, flow: Pick<TaskFlow, 'status' | 'decision'>): boolean => !!flow.decision && !!props[flow.decision.id] && !props[flow.status.id]

/** Whether a task that comes after this row has to wait for it. A decision is never "done", so it holds nothing up. */
export const holdsUp = (props: Record<string, unknown>, flow: Pick<TaskFlow, 'status' | 'decision'>): boolean => stateOfRow(props, flow.status) !== 'done' && !isDecisionRow(props, flow)

/** The rows that have to be done before this one. */
export function comesAfterOf(props: Record<string, unknown>, field: CollectionField): string[] {
  const v = props[field.id]
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** A task as somebody sees it who looks for work: a task to do can start, or waits for what comes before it. */
export type FlowState = 'doing' | 'ready' | 'waiting' | 'blocked' | 'review' | 'done'
export const flowStateOf = (state: TaskState, waitsFor: number): FlowState => (state === 'todo' ? (waitsFor > 0 ? 'waiting' : 'ready') : state)
