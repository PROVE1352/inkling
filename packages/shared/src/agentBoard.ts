import { subItemsField } from './collectionFields'
import type { CollectionField } from './index'

// ---------------------------------------------------------------------------
// Boards of tasks that agents work on (docs/adr/3130-* .. 3134-*)
// ---------------------------------------------------------------------------

/** What a task's status means, whatever its options are called. */
export type TaskState = 'todo' | 'doing' | 'blocked' | 'review' | 'done'

/** Ids of the options and properties of the built-in board. They stay when somebody renames them. */
export const BOARD_STATUS_IDS: readonly TaskState[] = ['todo', 'doing', 'blocked', 'review', 'done']
export const BOARD_DECISION_FIELD = 'decision'
export const BOARD_EVIDENCE_FIELD = 'evidence'

const NAMES: [TaskState, RegExp][] = [
  ['done', /^(done|completed?|closed|finished|shipped|merged|cancell?ed|won'?t do|완료|완료됨|끝|끝남|종료|취소|취소됨)$/],
  ['blocked', /^(blocked|stuck|막힘|막혔음|막힌 일)$/],
  ['review', /^((in |to |needs )?review|reviewing|검토|검토 중|검토중|확인 중|리뷰)$/],
  ['doing', /^(doing|in progress|in-progress|started|wip|working|진행 중|진행중|진행|하는 중)$/],
]

export function taskStateOf(option: { id: string; name: string } | undefined): TaskState {
  if (!option) return 'todo'
  const byId = BOARD_STATUS_IDS.find((s) => s === option.id)
  if (byId) return byId
  const name = option.name.normalize('NFKC').trim().toLowerCase()
  return NAMES.find(([, re]) => re.test(name))?.[0] ?? 'todo'
}

export interface TaskBoard {
  status: CollectionField
  /** The parent item: a task without one is a goal, or work for anybody. */
  parent: CollectionField
  /** `TASK-12` */
  taskId: CollectionField
  /** Holds the value of a decision (built-in board since 0.37). */
  decision: CollectionField | null
}

/**
 * The parts of a database that agents share work in: IDs, sub-tasks, and a status one of whose options means done. Null for
 * any other database. Boards of the template from before 0.37, and boards people made themselves, are boards too.
 */
export function taskBoardOf(fields: CollectionField[], collectionId: string): TaskBoard | null {
  const taskId = fields.find((f) => f.type === 'uniqueId')
  const parent = subItemsField(fields, collectionId)
  const status = fields.find((f) => f.type === 'select' && f.options?.some((o) => taskStateOf(o) === 'done'))
  if (!taskId || !parent || !status) return null
  return { status, parent, taskId, decision: fields.find((f) => f.id === BOARD_DECISION_FIELD && f.type === 'text') ?? null }
}

/** `TASK-12`, or `12` in a database whose IDs have no prefix. */
export function taskName(board: Pick<TaskBoard, 'taskId'>, n: number): string {
  const prefix = board.taskId.uniqueId?.prefix
  return prefix ? `${prefix}-${n}` : String(n)
}

/** A task of a run among those that have an order (docs/adr/3175-*): what comes before it, of the tasks listed. */
export interface TeamRunFlowTaskDTO {
  id: string
  title: string
  state: TaskState
  after: string[]
  /** How many rows it still waits for, those outside of the goal too; absent when none (0.43). */
  waitsFor?: number
  changedAt: string
  questions?: number
  answered?: true
  claim?: TeamRunTaskDTO['claim']
}

/** One task of a run that says something: a question, a stop, or somebody at work on it. */
export interface TeamRunTaskDTO {
  id: string
  title: string
  state: TaskState
  questions: number
  /** Blocked by the agent that asked, answered since (docs/adr/3230-*): it waits for the agent, for no person. Not among `blocked`. */
  answered?: true
  /** Who has it in hand (a claim on the row, docs/adr/3080-*). */
  claim?: { client?: string; person?: string; agent?: string; run?: boolean; expiresAt: string; ended: boolean }
}

/**
 * A goal an agent took on, with its tasks (docs/adr/3130-*): a row without a parent task that an agent connection made, in a
 * database that is a TaskBoard. Only of rows the reader sees; the counts are of those too.
 */
export interface TeamRunDTO {
  /** The goal's row. */
  id: string
  taskId: string
  title: string
  boardId: string
  /** Whose agent made it: from the server, not from what the agent says. */
  userId: string
  person: string
  client: string
  connection: string | null
  /** The goal is closed. */
  done: boolean
  /** Closed, made by an agent of the reader, and the reader has not looked at it since (docs/adr/3163-*). */
  unseen?: true
  /** Its tasks, at any depth. */
  tasks: number
  left: number
  blocked: number
  /** Tasks that still say "blocked" though the question of the agent was answered; absent when none. */
  answered?: number
  /** Tasks whose claim ran out before they were done. */
  stopped: number
  /** Open questions on the goal and its tasks. */
  questions: number
  /** Those that ask the reader: thread ids (GET /threads has their text). */
  asked: string[]
  lastAt: string
  /** What people need to see of its tasks, the most urgent first; not all of them. */
  shown: TeamRunTaskDTO[]
  /** The tasks that come before or after others, when there are any and not too many to draw. */
  flow?: TeamRunFlowTaskDTO[]
}
