import { createContext, useContext, useMemo, useState } from 'react'
import {
  DndContext,
  MouseSensor,
  rectIntersection,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type {
  CollectionField,
  CollectionViewDTO,
  MemberDTO,
  RowDTO,
  ViewConfig,
} from '@inkling/shared'
import { useT } from '../../i18n'
import { formatUniqueId, parentOf, subItemsField, taskStateOf } from '@inkling/shared'
import { applyView, orderedFields } from '../../lib/collection'
import { useCollectionRefs } from './refsContext'
import { useHoldRows } from '../../lib/rowsNotices'
import { midOrder } from '../../lib/sortOrder'
import { OPTION_DOT_CLASS } from '../../lib/optionColors'
import { PlusIcon } from '../Icons'
import { usePointerAt } from '../dnd/pointer'
import { IconButton } from '../ui/Button'
import { CardProps } from './CardProps'
import { VoteCell } from './cells/VoteCell'
import { useOpenRow } from './embedContext'
import { useCollectionReadOnly, useCollectionSetupLocked } from './readOnlyContext'
import { S } from './strings'
import { RowMarks } from './RowMarks'

// Cards rendered per column before "Show more" (docs/adr/0709-*). A 10 000-row board rendered
// every card: 51 k DOM nodes and ~5.7 s of long tasks to open the view.
const BOARD_PAGE = 50

const NONE = '__none__'
const colDropId = (key: string) => `col:${key}`

type Column = { key: string; label: string; color?: string; rows: RowDTO[] }

/** What every card of a board knows of the others: which number it has, what it is a part of, how far its own parts are. */
interface Family {
  number: CollectionField | null
  parent: CollectionField | null
  parts: ReadonlyMap<string, { done: number; all: number }>
}
const BoardFamily = createContext<Family>({ number: null, parent: null, parts: new Map() })

/** The small line over the title: the number, and the name of what it is a part of (docs/adr/3164-*). */
function CardHead({ row }: { row: RowDTO }) {
  const { number, parent } = useContext(BoardFamily)
  const refs = useCollectionRefs()
  const id = number ? formatUniqueId(number, row.props[number.id]) : ''
  const above = parentOf(row.props, parent)
  const of = above ? refs?.[above]?.title : undefined
  if (!id && !of) return null
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-sub">
      {id && <span className="shrink-0 tabular-nums">{id}</span>}
      {of && (
        <span className="min-w-0 truncate" title={`${parent!.name}: ${of}`}>
          {of}
        </span>
      )}
    </div>
  )
}

function CardParts({ row }: { row: RowDTO }) {
  const t = useT()
  const p = useContext(BoardFamily).parts.get(row.id)
  if (!p) return null
  return (
    <div className="mt-1.5 flex items-center gap-2" data-testid="card-parts" title={t('teamRuns.progress', { tasks: p.all, done: p.done })}>
      <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-hover">
        <span className="block h-full rounded-full bg-accent" style={{ width: `${(100 * p.done) / p.all}%` }} />
      </span>
      <span className="shrink-0 text-xs leading-4 tabular-nums text-sub">
        {p.done}/{p.all}
      </span>
    </div>
  )
}

const BoardDnd = createContext<{ activeId: string | null; overCol: string | null }>({
  activeId: null,
  overCol: null,
})

function Card({
  row,
  wsId,
  cardFields,
  members,
}: {
  row: RowDTO
  wsId: string
  cardFields: CollectionField[]
  members?: MemberDTO[]
}) {
  const t = useT()
  const openRow = useOpenRow(wsId)
  const { activeId } = useContext(BoardDnd)
  const readOnly = useCollectionReadOnly()
  const { setNodeRef, listeners, attributes } = useDraggable({ id: row.id, disabled: readOnly })
  const { setNodeRef: setDrop } = useDroppable({ id: row.id })
  const dragging = activeId === row.id

  const votes = cardFields.filter((f) => f.type === 'votes')

  return (
    <div
      ref={(el) => {
        setNodeRef(el)
        setDrop(el)
      }}
      data-card-id={row.id}
      {...listeners}
      {...attributes}
      onClick={() => openRow(row.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget && !e.nativeEvent.isComposing) openRow(row.id)
      }}
      className={`nd-card flex cursor-pointer flex-col gap-0.5 px-3 py-2.5 ${
        dragging ? 'opacity-40' : ''
      }`}
    >
      <CardHead row={row} />
      <div className="line-clamp-3 text-[length:var(--nd-row-text)] font-medium leading-snug text-ink [overflow-wrap:anywhere]">
        {row.title || t('common.untitled')}
      </div>
      <CardParts row={row} />
      <RowMarks row={row} className="mt-1" wide />
      <CardProps fields={cardFields} row={row} members={members} />
      {votes.map((f) => (
        <div key={f.id} className="-mx-1.5 mt-1">
          <VoteCell field={f} rowId={row.id} rowTitle={row.title} props={row.props} members={members} place="card" />
        </div>
      ))}
    </div>
  )
}

function ColumnView({
  col,
  wsId,
  cardFields,
  members,
  onCreate,
}: {
  col: Column
  wsId: string
  cardFields: CollectionField[]
  members?: MemberDTO[]
  onCreate: () => void
}) {
  const t = useT()
  const { overCol } = useContext(BoardDnd)
  const readOnly = useCollectionReadOnly()
  const { setNodeRef } = useDroppable({ id: colDropId(col.key) })
  const active = overCol === col.key
  const [limit, setLimit] = useState(BOARD_PAGE)
  const visible = col.rows.length > limit ? col.rows.slice(0, limit) : col.rows
  const hidden = col.rows.length - visible.length

  return (
    <div
      ref={setNodeRef}
      // five of them stand side by side in the width of a page
      className={`nd-lane flex min-w-[11.5rem] max-w-80 flex-1 basis-0 flex-col p-1.5 max-sm:min-w-[17rem] ${active ? 'bg-accent-soft!' : ''}`}
    >
      <div className="flex min-h-8 items-center gap-1.5 pl-2">
        {col.color ? (
          <span className={`h-2.5 w-2.5 rounded-full ${OPTION_DOT_CLASS[col.color as keyof typeof OPTION_DOT_CLASS]}`} />
        ) : (
          <span className="h-2.5 w-2.5 rounded-full bg-gray-300 dark:bg-gray-600" />
        )}
        <span className="min-w-0 truncate text-sm font-medium text-ink">{col.label}</span>
        <span className="text-xs tabular-nums text-sub">{col.rows.length}</span>
        {!readOnly && (
          <IconButton label={`${t('table.newRow')}: ${col.label}`} onClick={onCreate} data-new-row data-print-hide className="ml-auto">
            <PlusIcon size={15} />
          </IconButton>
        )}
      </div>
      <div className="mt-0.5 flex min-h-24 flex-1 flex-col gap-1.5">
        {visible.map((row) => (
          <Card
            key={row.id}
            row={row}
            wsId={wsId}
            cardFields={cardFields}
            members={members}
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setLimit((l) => l + BOARD_PAGE)}
            className="nd-grid-new"
          >
            {S.boardShowMore(Math.min(hidden, BOARD_PAGE))}
          </button>
        )}
      </div>
    </div>
  )
}

export function BoardView({
  view,
  fields,
  rows,
  members,
  wsId,
  onCommitProps,
  onUpdateConfig,
  onCreateRowInColumn,
  onReorderRow,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  members?: MemberDTO[]
  wsId: string
  onCommitProps: (rowId: string, patch: Record<string, unknown>) => void
  onUpdateConfig: (config: ViewConfig) => void
  onCreateRowInColumn: (optionId: string | null) => void
  /** omitted: cards change column but keep the database's order (a page guest) */
  onReorderRow?: (rowId: string, sortOrder: number) => void
}) {
  const t = useT()
  const setupLocked = useCollectionSetupLocked()
  const [activeId, setActiveId] = useState<string | null>(null)
  useHoldRows(activeId !== null)
  const [overCol, setOverCol] = useState<string | null>(null)
  const [collisionDetection, pointer] = usePointerAt(rectIntersection)
  const sensors = useSensors(
    // Touch needs a long press to drag, so finger scrolling isn't swallowed as a card drag (same rule as AppDnd).
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const groupField = fields.find(
    (f) => f.id === view.config.groupByFieldId && f.type === 'select',
  )

  // The number and the parent stand over the title, when the view shows them; the card does not say them twice.
  const { cardFields, family } = useMemo(() => {
    const shown = orderedFields(fields, view.config).filter((f) => f.id !== groupField?.id)
    const sub = subItemsField(fields)
    const number = shown.find((f) => f.type === 'uniqueId') ?? null
    const parts = new Map<string, { done: number; all: number }>()
    const done = new Set((groupField?.options ?? []).filter((o) => taskStateOf(o) === 'done').map((o) => o.id))
    if (sub && done.size)
      for (const r of rows) {
        const above = parentOf(r.props, sub)
        if (!above) continue
        const p = parts.get(above) ?? { done: 0, all: 0 }
        p.all++
        if (done.has(String(r.props[groupField!.id]))) p.done++
        parts.set(above, p)
      }
    const parent = sub && shown.some((f) => f.id === sub.id) ? sub : null
    return { cardFields: shown.filter((f) => f !== number && f.id !== parent?.id), family: { number, parent, parts } }
  }, [fields, rows, view.config, groupField])

  // Apply filters (+ sortOrder order when no sort is configured)
  const ordered = useMemo(() => {
    const base = applyView(rows, fields, view.config)
    return view.config.sorts?.length
      ? base
      : [...base].sort((a, b) => a.sortOrder - b.sortOrder)
  }, [rows, fields, view.config])

  const columns = useMemo<Column[]>(() => {
    if (!groupField) return []
    const optionIds = new Set((groupField.options ?? []).map((o) => o.id))
    const groupOf = (r: RowDTO): string => {
      const v = r.props[groupField.id]
      return typeof v === 'string' && optionIds.has(v) ? v : NONE
    }
    const cols: Column[] = (groupField.options ?? []).map((o) => ({
      key: o.id,
      label: o.name,
      color: o.color,
      rows: [],
    }))
    cols.push({ key: NONE, label: t('board.noGroup'), rows: [] })
    const byKey = new Map(cols.map((c) => [c.key, c]))
    for (const r of ordered) byKey.get(groupOf(r))!.rows.push(r)
    // rows without a value have a column when there are any
    return cols.filter((c) => c.key !== NONE || c.rows.length > 0 || cols.length === 1)
  }, [groupField, ordered, t])

  // No group field → hint + select-field picker
  if (!groupField) {
    const selectFields = fields.filter((f) => f.type === 'select')
    if (setupLocked) return <p className="px-4 py-10 text-center text-sm text-sub">{t('collection.viewNotSet')}</p>
    return (
      <div className="px-4 py-10 text-center">
        <p className="mb-3 text-sm text-sub">
          {t('board.pickGroupPrompt')}
        </p>
        {selectFields.length === 0 ? (
          <p className="text-sm text-sub">{t('board.noSelectFields')}</p>
        ) : (
          <select
            value=""
            onChange={(e) =>
              e.target.value &&
              onUpdateConfig({ ...view.config, groupByFieldId: e.target.value })
            }
            className="nd-field"
          >
            <option value="">{t('board.pickGroupField')}</option>
            {selectFields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
      </div>
    )
  }

  const rowColKey = new Map<string, string>()
  for (const c of columns) for (const r of c.rows) rowColKey.set(r.id, c.key)

  const resolve = (
    e: DragMoveEvent | DragEndEvent,
  ): { colKey: string; beforeId: string | null } | null => {
    const oId = e.over ? String(e.over.id) : null
    if (!oId) return null
    if (oId.startsWith('col:')) return { colKey: oId.slice(4), beforeId: null }
    // Over a card: that card's column + before/after
    const colKey = rowColKey.get(oId)
    if (colKey === undefined) return null
    const el = document.querySelector<HTMLElement>(`[data-card-id="${oId}"]`)
    if (!el) return { colKey, beforeId: oId }
    const rect = el.getBoundingClientRect()
    const after = ((pointer.current?.y ?? rect.top) - rect.top) / rect.height > 0.5
    const colRows = columns.find((c) => c.key === colKey)!.rows
    const idx = colRows.findIndex((r) => r.id === oId)
    if (!after) return { colKey, beforeId: oId }
    const next = colRows[idx + 1]
    return { colKey, beforeId: next ? next.id : null }
  }

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id))
  const onDragMove = (e: DragMoveEvent) => {
    const r = resolve(e)
    setOverCol(r?.colKey ?? null)
  }
  const onDragCancel = () => {
    setActiveId(null)
    setOverCol(null)
  }
  const onDragEnd = (e: DragEndEvent) => {
    const aId = String(e.active.id)
    const r = resolve(e)
    setActiveId(null)
    setOverCol(null)
    if (!r) return
    const targetOption = r.colKey === NONE ? null : r.colKey

    // group change
    const curCol = rowColKey.get(aId)
    const curOption = curCol === NONE ? null : curCol
    if (curOption !== targetOption) {
      onCommitProps(aId, { [groupField.id]: targetOption })
    }

    // compute order (target column without the dragged card)
    const colRows = columns
      .find((c) => c.key === r.colKey)!
      .rows.filter((row) => row.id !== aId)
    let idx = r.beforeId ? colRows.findIndex((row) => row.id === r.beforeId) : colRows.length
    if (idx < 0) idx = colRows.length
    const prev = colRows[idx - 1]?.sortOrder
    const next = colRows[idx]?.sortOrder
    onReorderRow?.(aId, midOrder(prev, next))
  }

  return (
    <BoardFamily.Provider value={family}>
    <BoardDnd.Provider value={{ activeId, overCol }}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <div className="nd-wide-scroll flex items-stretch gap-2.5 overflow-x-auto pb-2 pt-1.5" data-testid="board">
          {columns.map((col) => (
            <ColumnView
              key={col.key}
              col={col}
              wsId={wsId}
              cardFields={cardFields}
              members={members}
              onCreate={() =>
                onCreateRowInColumn(col.key === NONE ? null : col.key)
              }
            />
          ))}
        </div>
      </DndContext>
    </BoardDnd.Provider>
    </BoardFamily.Provider>
  )
}
