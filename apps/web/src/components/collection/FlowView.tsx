import { useMemo } from 'react'
import type { CollectionField, CollectionViewDTO, MemberDTO, RowDTO, TaskState } from '@inkling/shared'
import { agentRefOfCell, BOARD_EVIDENCE_FIELD, comesAfterField, comesAfterOf, doneSelect, flowStateOf, holdsUp, isDecisionRow, stateOfRow, taskFlowOf } from '@inkling/shared'
import { useT } from '../../i18n'
import { applyView } from '../../lib/collection'
import { flowFields } from '../../lib/flowFields'
import { toast } from '../../lib/toast'
import { useIsPhone } from '../../lib/useMediaQuery'
import type { FlowTask } from '../flow/FlowCard'
import { FlowGraph } from '../flow/FlowGraph'
import { FlowList } from '../flow/FlowList'
import { Button } from '../ui/Button'
import { EmptyState } from '../ui/EmptyState'
import { useOpenRow } from './embedContext'
import { useCollectionReadOnly } from './readOnlyContext'
import { ViewIcon } from './viewIcons'

/** The rows as tasks in their order (docs/adr/3174-*): the properties "Status" and "Comes after" drawn as stages and lines. */
export function FlowView({
  view,
  fields,
  rows,
  members,
  wsId,
  collectionId,
  onCommitProps,
  onAddFields,
  adding,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  members?: MemberDTO[]
  wsId: string
  collectionId: string
  onCommitProps: (rowId: string, patch: Record<string, unknown>) => void
  /** Adds the properties the flow needs; omitted where the reader may not. */
  onAddFields?: (next: CollectionField[]) => void
  adding?: boolean
}) {
  const t = useT()
  const phone = useIsPhone()
  const readOnly = useCollectionReadOnly()
  const openRow = useOpenRow(wsId)
  const flow = taskFlowOf(fields, collectionId)

  const tasks = useMemo<FlowTask[]>(() => {
    if (!flow) return []
    const state = new Map<string, TaskState>(rows.map((r) => [r.id, stateOfRow(r.props, flow.status)]))
    const open = new Set(rows.filter((r) => holdsUp(r.props, flow)).map((r) => r.id))
    const person = fields.find((f) => f.type === 'person')
    const evidence = fields.find((f) => f.id === BOARD_EVIDENCE_FIELD && f.type === 'text')
    const shown = applyView(rows, fields, view.config).filter((r) => !isDecisionRow(r.props, flow))
    return (view.config.sorts?.length ? shown : [...shown].sort((a, b) => a.sortOrder - b.sortOrder)).map((r) => {
      const own = state.get(r.id)!
      // rows a filter leaves out still count: a task waits for them all the same
      const after = comesAfterOf(r.props, flow.after).filter((id) => state.has(id))
      const waitsFor = after.filter((id) => open.has(id)).length
      const who = person && members?.find((m) => m.id === r.props[person.id])
      const proof = evidence && r.props[evidence.id]
      return {
        id: r.id,
        title: r.title,
        state: flowStateOf(own, waitsFor),
        ...(own === 'todo' ? {} : { word: flow.status.options?.find((o) => o.id === r.props[flow.status.id])?.name }),
        waitsFor,
        after,
        claim: r.claim,
        ...(who ? { person: { name: who.name, agent: !!agentRefOfCell(r.props, person.id) } } : {}),
        questions: r.openQuestions,
        changedAt: r.updatedAt,
        ...(typeof proof === 'string' && proof ? { evidence: proof } : {}),
      }
    })
    // flow is made of fields
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, fields, view.config, members])

  if (!flow) {
    const names = [...(doneSelect(fields) ? [] : [t('flow.statusName')]), ...(comesAfterField(fields, collectionId) ? [] : [t('flow.fieldName')])]
    return (
      <EmptyState
        icon={<ViewIcon type="flow" size={20} />}
        title={t('flow.setupTitle')}
        hint={onAddFields ? undefined : t('collection.viewNotSet')}
        action={
          onAddFields && (
            <Button variant="primary" busy={adding} data-testid="flow-setup" onClick={() => onAddFields(flowFields(fields, collectionId, t))}>
              {t('flow.setup', { names: names.join(', ') })}
            </Button>
          )
        }
      />
    )
  }
  if (!tasks.length) return <p className="px-2 py-10 text-center text-sm text-sub">{t('flow.empty')}</p>
  if (phone) return <FlowList tasks={tasks} onOpen={openRow} />

  const set = (to: string, change: (ids: string[]) => string[]) => {
    const row = rows.find((r) => r.id === to)
    if (!row) return
    const next = change(comesAfterOf(row.props, flow.after))
    onCommitProps(to, { [flow.after.id]: next.length ? next : null })
  }
  return (
    <FlowGraph
      tasks={tasks}
      onOpen={openRow}
      onLink={readOnly ? undefined : (from, to) => set(to, (ids) => [...ids, from])}
      onUnlink={readOnly ? undefined : (from, to) => set(to, (ids) => ids.filter((x) => x !== from))}
      onLoop={() => toast({ message: t('errors.FLOW_LOOP'), wrap: true })}
    />
  )
}
