import { createContext, useContext, useMemo, useState } from 'react'
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type {
  CollectionField,
  CollectionViewDTO,
  MemberDTO,
  RowDTO,
  ViewConfig,
} from '@inkling/shared'
import { fmtDate, fmtMonthYear, useT, weekdayNames } from '../../i18n'
import { applyView } from '../../lib/collection'
import { useHoldRows } from '../../lib/rowsNotices'
import { toISODate, todayISODate } from '../../lib/time'
import { useIsPhone } from '../../lib/useMediaQuery'
import { ChevronRightIcon, PlusIcon } from '../Icons'
import { Button, IconButton } from '../ui/Button'
import { RowText } from '../ui/Group'
import { useOpenRow } from './embedContext'
import { useCollectionReadOnly, useCollectionSetupLocked } from './readOnlyContext'

// Values are 'YYYY-MM-DD' strings (M3 convention). Build them from local fields (toISODate) to
// avoid UTC drift, and do all matching/comparison on the strings (no toISOString / Date compares).

const MAX_CHIPS = 3
// A phone's seven columns are too narrow for words: a day shows dots, and the chosen day's rows stand under the month.
const MAX_DOTS = 3

/** 'YYYY-MM-DD' → "January 3, Sun", from its own parts: parsed as a string it would be UTC */
const dayName = (ymd: string) => fmtDate(new Date(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)), { month: 'long', day: 'numeric', weekday: 'short' })

type Cell = { date: string; day: number; inMonth: boolean; isToday: boolean }

const CalDnd = createContext<{ activeId: string | null; overDay: string | null }>({
  activeId: null,
  overDay: null,
})

// Row chip inside a day cell: draggable (moves the date), click opens the page.
function Chip({ row, wsId, line = false }: { row: RowDTO; wsId: string; /** a line of the chosen day (phones) */ line?: boolean }) {
  const t = useT()
  const openRow = useOpenRow(wsId)
  const { activeId } = useContext(CalDnd)
  const readOnly = useCollectionReadOnly()
  const { setNodeRef, listeners, attributes } = useDraggable({ id: row.id, disabled: readOnly })
  const dragging = activeId === row.id
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={() => openRow(row.id)}
      title={row.title || t('common.untitled')}
      className={`cursor-pointer ${line ? 'nd-row nd-card' : 'nd-card truncate rounded-[0.375rem]! px-1.5 py-1 text-xs leading-4'} ${dragging ? 'opacity-40' : ''}`}
    >
      {line ? <RowText title={row.title || t('common.untitled')} /> : row.title || t('common.untitled')}
    </div>
  )
}

function DayCell({
  cell,
  rows,
  wsId,
  onCreate,
  phone,
  chosen,
  onChoose,
}: {
  cell: Cell
  rows: RowDTO[]
  wsId: string
  onCreate: (date: string) => void
  phone: boolean
  chosen: boolean
  onChoose: (date: string) => void
}) {
  const t = useT()
  const { overDay } = useContext(CalDnd)
  const readOnly = useCollectionReadOnly()
  const { setNodeRef } = useDroppable({ id: `day:${cell.date}` })
  const active = overDay === cell.date
  const number = (
    <span
      className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[13px] tabular-nums ${
        cell.isToday ? 'bg-accent-fill font-semibold text-white' : cell.inMonth ? 'text-ink' : 'text-sub'
      }`}
    >
      {cell.day}
    </span>
  )

  if (phone) {
    return (
      <button
        ref={setNodeRef}
        type="button"
        aria-pressed={chosen}
        aria-label={`${dayName(cell.date)}, ${t('calendarView.rowCount', { count: rows.length })}`}
        onClick={() => onChoose(cell.date)}
        className={`flex h-12 min-w-0 flex-col items-center gap-0.5 rounded-[var(--radius-sm)] pt-1 -outline-offset-2 ${active ? 'bg-accent-soft' : chosen ? 'bg-active' : ''}`}
      >
        {number}
        <span className="flex h-1.5 gap-0.5" aria-hidden>
          {rows.slice(0, MAX_DOTS).map((r) => (
            <span key={r.id} className="size-1.5 rounded-full bg-accent" />
          ))}
        </span>
      </button>
    )
  }

  const shown = rows.slice(0, MAX_CHIPS)
  const overflow = rows.length - shown.length
  return (
    <div
      ref={setNodeRef}
      className={`group/day flex min-h-[104px] min-w-0 flex-col gap-1 rounded-[var(--radius-sm)] p-1 ${active ? 'bg-accent-soft' : cell.inMonth ? 'bg-(--nd-lane)' : ''}`}
    >
      <div className="flex items-center justify-between">
        {number}
        {!readOnly && (
          <IconButton
            label={t('calendarView.newRowOnDate')}
            onClick={() => onCreate(cell.date)}
            className="size-6! opacity-0 focus-visible:opacity-100 group-hover/day:opacity-100 pointer-coarse:opacity-100"
          >
            <PlusIcon size={14} />
          </IconButton>
        )}
      </div>
      <div className="flex min-h-0 flex-col gap-1">
        {shown.map((row) => (
          <Chip key={row.id} row={row} wsId={wsId} />
        ))}
        {overflow > 0 && <span className="px-1.5 text-xs text-sub">+{overflow}</span>}
      </div>
    </div>
  )
}

export function CalendarView({
  view,
  fields,
  rows,
  wsId,
  onCommitProps,
  onUpdateConfig,
  onCreateRowOnDate,
}: {
  view: CollectionViewDTO
  fields: CollectionField[]
  rows: RowDTO[]
  members?: MemberDTO[]
  wsId: string
  onCommitProps: (rowId: string, patch: Record<string, unknown>) => void
  onUpdateConfig: (config: ViewConfig) => void
  onCreateRowOnDate: (dateFieldId: string, date: string) => void
}) {
  const t = useT()
  const setupLocked = useCollectionSetupLocked()
  // Month on screen (local time). {year, month0}
  const [cursor, setCursor] = useState(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() }
  })
  const phone = useIsPhone()
  const readOnly = useCollectionReadOnly()
  const [day, setDay] = useState(todayISODate)
  const [activeId, setActiveId] = useState<string | null>(null)
  useHoldRows(activeId !== null)
  const [overDay, setOverDay] = useState<string | null>(null)
  const sensors = useSensors(
    // Touch needs a long press to drag, so finger scrolling isn't swallowed as a card drag (same rule as AppDnd).
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const dateField = fields.find(
    (f) => f.id === view.config.dateFieldId && f.type === 'date',
  )

  // date → rows (with the filter/sort config applied). Values that aren't 'YYYY-MM-DD' strings are ignored.
  const byDate = useMemo(() => {
    const map = new Map<string, RowDTO[]>()
    if (!dateField) return map
    for (const row of applyView(rows, fields, view.config)) {
      const v = row.props[dateField.id]
      if (typeof v !== 'string' || v === '') continue
      const arr = map.get(v)
      if (arr) arr.push(row)
      else map.set(v, [row])
    }
    return map
  }, [rows, fields, view.config, dateField])

  // Month grid cells (whole weeks). The grid starts on the Sunday of the week containing the 1st.
  const cells = useMemo<Cell[]>(() => {
    const { year, month } = cursor
    const first = new Date(year, month, 1)
    const startOffset = first.getDay() // 0=Sun … 6=Sat
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const total = startOffset + daysInMonth
    const weeks = Math.ceil(total / 7)
    const today = todayISODate()
    const out: Cell[] = []
    for (let i = 0; i < weeks * 7; i++) {
      // Date(year, month, dayNum) normalizes negative/overflowing dayNum in local time, so UTC never gets involved.
      const d = new Date(year, month, 1 - startOffset + i)
      const date = toISODate(d)
      out.push({
        date,
        day: d.getDate(),
        inMonth: d.getMonth() === month,
        isToday: date === today,
      })
    }
    return out
  }, [cursor])

  const goPrev = () =>
    setCursor((c) =>
      c.month === 0 ? { year: c.year - 1, month: 11 } : { ...c, month: c.month - 1 },
    )
  const goNext = () =>
    setCursor((c) =>
      c.month === 11 ? { year: c.year + 1, month: 0 } : { ...c, month: c.month + 1 },
    )
  const goToday = () => {
    const now = new Date()
    setCursor({ year: now.getFullYear(), month: now.getMonth() })
  }

  // ---- no (valid) date field → hint + picker dropdown ----
  if (!dateField) {
    const dateFields = fields.filter((f) => f.type === 'date')
    if (setupLocked) return <p className="px-4 py-10 text-center text-sm text-sub">{t('collection.viewNotSet')}</p>
    return (
      <div className="px-4 py-10 text-center">
        <p className="mb-3 text-sm text-sub">
          {t('calendarView.pickDatePrompt')}
        </p>
        {dateFields.length === 0 ? (
          <p className="text-sm text-sub">{t('calendarView.addDateFirst')}</p>
        ) : (
          <select
            value=""
            onChange={(e) =>
              e.target.value &&
              onUpdateConfig({ ...view.config, dateFieldId: e.target.value })
            }
            className="nd-field"
          >
            <option value="">{t('calendarView.pickDateField')}</option>
            {dateFields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
      </div>
    )
  }

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id))
  const onDragCancel = () => {
    setActiveId(null)
    setOverDay(null)
  }
  const onDragEnd = (e: DragEndEvent) => {
    const rowId = String(e.active.id)
    const overId = e.over ? String(e.over.id) : null
    setActiveId(null)
    setOverDay(null)
    if (!overId || !overId.startsWith('day:')) return
    const date = overId.slice(4)
    const cur = rows.find((r) => r.id === rowId)?.props[dateField.id]
    if (cur === date) return // string compare: same date → no-op
    onCommitProps(rowId, { [dateField.id]: date })
  }

  return (
    <div className="mt-1.5">
      {/* header: navigation + today */}
      <div className="mb-1 flex items-center gap-1">
        <h2 className="min-w-0 flex-1 truncate px-2 text-[0.9375rem] font-semibold text-ink">{fmtMonthYear(cursor.year, cursor.month)}</h2>
        <Button size="sm" variant="quiet" onClick={goToday}>
          {t('common.today')}
        </Button>
        <IconButton label={t('calendarView.prevMonth')} onClick={goPrev}>
          <ChevronRightIcon size={16} className="rotate-180" />
        </IconButton>
        <IconButton label={t('calendarView.nextMonth')} onClick={goNext}>
          <ChevronRightIcon size={16} />
        </IconButton>
      </div>

      <CalDnd.Provider value={{ activeId, overDay }}>
        <DndContext
          sensors={sensors}
          onDragStart={onDragStart}
          onDragOver={(e) => {
            const overId = e.over ? String(e.over.id) : null
            setOverDay(overId?.startsWith('day:') ? overId.slice(4) : null)
          }}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
        >
          <div className="grid grid-cols-7 gap-1">
            {weekdayNames('short').map((w, i) => (
              <div key={i} className="py-1 text-center text-xs font-medium text-sub">
                {w}
              </div>
            ))}
            {cells.map((cell) => (
              <DayCell
                key={cell.date}
                cell={cell}
                rows={byDate.get(cell.date) ?? []}
                wsId={wsId}
                onCreate={(date) => onCreateRowOnDate(dateField.id, date)}
                phone={phone}
                chosen={cell.date === day}
                onChoose={setDay}
              />
            ))}
          </div>
          {phone && (
            <section className="mt-2" aria-live="polite">
              <div className="nd-label px-1!">
                <h3 className="font-medium">{dayName(day)}</h3>
                {!readOnly && (
                  <Button size="sm" variant="quiet" className="ml-auto" icon={<PlusIcon size={14} />} onClick={() => onCreateRowOnDate(dateField.id, day)}>
                    {t('table.newRow')}
                  </Button>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                {(byDate.get(day) ?? []).map((row) => (
                  <Chip key={row.id} row={row} wsId={wsId} line />
                ))}
                {!byDate.get(day)?.length && <p className="px-1 py-2 text-sm text-sub">{t('calendarView.noRowsOnDay')}</p>}
              </div>
            </section>
          )}
        </DndContext>
      </CalDnd.Provider>
    </div>
  )
}
