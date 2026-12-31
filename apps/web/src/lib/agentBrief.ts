import type { CollectionField, TaskBoard, TaskState } from '@inkling/shared'
import { BOARD_EVIDENCE_FIELD, comesAfterField, taskStateOf } from '@inkling/shared'
import type { t as translate } from '../i18n'

/**
 * What a person pastes to the agent that directs others (docs/adr/3133-*): the goal, the board, and how work is shared on it. It names
 * the properties and options as they are called on this board, so it fits boards of either language, older ones and renamed ones.
 */
export function agentBrief(t: typeof translate, a: { board: TaskBoard; fields: CollectionField[]; url: string; goal: string }): string {
  const { board, fields } = a
  const option = (s: TaskState) => board.status.options?.find((o) => taskStateOf(o) === s)?.name
  const prefix = board.taskId.uniqueId?.prefix
  const order = comesAfterField(fields)
  const names = {
    status: board.status.name,
    parent: board.parent.name,
    todo: option('todo') ?? '',
    doing: option('doing') ?? option('todo') ?? '',
    done: option('done') ?? '',
    blocked: option('blocked') ?? '',
    decision: board.decision?.name ?? '',
    evidence: fields.find((f) => f.id === BOARD_EVIDENCE_FIELD)?.name ?? '',
    order: order?.name ?? '',
    task: prefix ? `${prefix}-n` : 'n',
  }
  const steps = [
    t('agentBrief.goal', names),
    t('agentBrief.split', names),
    ...(order ? [t('agentBrief.order', names)] : []),
    t(names.evidence ? 'agentBrief.workersEvidence' : 'agentBrief.workers', names),
    ...(board.decision ? [t('agentBrief.decide', names)] : []),
    t(names.blocked ? 'agentBrief.askBlocked' : 'agentBrief.ask', names),
  ]
  return [`${t('agentBrief.goalLine')} ${a.goal.trim()}`.trimEnd(), t('agentBrief.boardLine', { url: a.url }), '', ...steps.map((s, i) => `${i + 1}. ${s}`), '', t('agentBrief.data')].join('\n')
}
