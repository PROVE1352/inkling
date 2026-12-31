import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type Modifier,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { CalendarEventDTO, DateItemKind } from '@inkling/shared'
import { useCalendar, useCreatePage, useQuickTask } from '../api'
import { DayPopover } from '../components/DayPopover'
import { Spinner } from '../components/Spinner'
import { CalendarDayIcon, CheckIcon, CheckSquareIcon, ChevronRightIcon, DatabaseIcon, FileTextIcon, PlusIcon, SlidersIcon } from '../components/Icons'
import { Popover } from '../components/Popover'
import { Button, IconButton } from '../components/ui/Button'
import { Segmented } from '../components/ui/Field'
import { Group, RowText } from '../components/ui/Group'
import { Notice } from '../components/ui/Notice'
import { ScreenHeader } from '../components/ui/Screen'
import { useDailyNote } from '../lib/dailyNote'
import {
  KIND_CHIP,
  KIND_DOT,
  KIND_LABEL,
  canReschedule,
  itemHref,
  itemKey,
  itemSource,
  useDateItemActions,
} from '../lib/dateItems'
import { newPageTarget } from '../lib/newPage'
import { getPrefs, setCalendarPref, usePrefs } from '../lib/prefs'
import { toISODate, todayISODate } from '../lib/time'
import { toast } from '../lib/toast'
import { useIsPhone } from '../lib/useMediaQuery'
import { fmtDate, fmtMonthYear, intlLocale, useT, weekdayNames } from '../i18n'
import '../components/lists.css'

// Global calendar — collection rows (every date field) · page date properties · daily notes · tasks inside documents,
// all on one calendar. Month/week views, kind filters, click an empty day → task/new page/daily, drag a chip → reschedule.
// On a phone the month shows only how much a day has; a press on a day lists it below, with what comes after it.
// Values are matched and compared only as local 'YYYY-MM-DD' strings (M9/M17 convention; avoids UTC shifts).

// Week starts on Sunday (index 0), as before; weekday names come from Intl via weekdayNames().
const KINDS: DateItemKind[] = ['row', 'page', 'daily', 'task']

const MAX_CHIPS = 3
// A phone's cell is about 50px wide: no title fits in it, so a day has a dot for each item.
const MAX_DOTS = 3

type Cell = { date: string; day: number; inMonth: boolean; isToday: boolean }

function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d)
}
function addDays(ymd: string, n: number): string {
  const d = parseYmd(ymd)
  return toISODate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n))
}

/** Week label, e.g. "Nov 1 – 7, 2026" (Intl range formatting, current locale). `short`, on a phone: without the year. */
function fmtWeekRange(s: Date, e: Date, short: boolean): string {
  const opts: Intl.DateTimeFormatOptions = { ...(short ? {} : { year: 'numeric' }), month: 'short', day: 'numeric' }
  try {
    return new Intl.DateTimeFormat(intlLocale(), opts).formatRange(s, e)
  } catch {
    return `${fmtDate(s, opts)} – ${fmtDate(e, opts)}`
  }
}

const DnDState = createContext<{ activeKey: string | null; overDay: string | null }>({
  activeKey: null,
  overDay: null,
})

// The day under the finger or the pointer, not the one the dragged row covers most: a row of the list is as wide as the grid.
const underPointer: CollisionDetection = (args) => {
  const hit = pointerWithin(args)
  return hit.length ? hit : rectIntersection(args)
}

/** What is carried hangs at the finger or the pointer, wherever on a wide row it was picked up. */
const atPointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  const at = activatorEvent && 'touches' in activatorEvent ? (activatorEvent as TouchEvent).touches[0] : (activatorEvent as MouseEvent | null)
  if (!at || !draggingNodeRect) return transform
  return { ...transform, x: transform.x + at.clientX - draggingNodeRect.left - 24, y: transform.y + at.clientY - draggingNodeRect.top - 32 }
}

// Prevents the click from the same pointer right after a drag from opening the chip.
let lastDragEndAt = 0

function KindIcon({ kind, size = 12 }: { kind: DateItemKind; size?: number }) {
  if (kind === 'task') return <CheckSquareIcon size={size} />
  if (kind === 'daily') return <CalendarDayIcon size={size} />
  if (kind === 'row') return <DatabaseIcon size={size} />
  return <FileTextIcon size={size} />
}

// Item chip — colored by kind, done items struck through and dimmed; everything except daily notes can be dragged to another date.
// Don't add separate onMouseDown/onTouchStart to the element that spreads dnd-kit listeners (it would override the sensor handlers).
function ItemChip({
  item,
  wsId,
  compact,
}: {
  item: CalendarEventDTO
  wsId: string
  compact: boolean
}) {
  const navigate = useNavigate()
  const t = useT()
  const { activeKey } = useContext(DnDState)
  const key = itemKey(item)
  const draggable = canReschedule(item)
  const { setNodeRef, listeners, attributes } = useDraggable({
    id: key,
    data: { item },
    disabled: !draggable,
  })
  const label = item.title || t('common.untitled')
  const tip = `${label} · ${KIND_LABEL[item.kind]} · ${itemSource(item)}${
    draggable ? '' : ` ${t('calendar.notDraggable')}`
  }`
  return (
    <button
      ref={setNodeRef}
      type="button"
      {...(draggable ? { ...attributes, ...listeners } : {})}
      data-chip
      data-kind={item.kind}
      data-done={item.done ? '1' : undefined}
      onClick={(e) => {
        e.stopPropagation()
        if (Date.now() - lastDragEndAt < 250) return
        navigate(itemHref(wsId, item))
      }}
      title={tip}
      className={`flex w-full min-w-0 items-center gap-1 rounded-[0.3125rem] px-1.5 py-0.5 text-left text-xs leading-tight transition-opacity hover:opacity-90 ${
        item.done ? 'bg-hover text-sub' : KIND_CHIP[item.kind]
      } ${
        activeKey === key ? 'opacity-30' : ''
      } ${draggable ? 'touch-manipulation' : ''}`}
    >
      <span className="shrink-0 leading-none">
        {item.kind === 'task' ? (
          item.done ? (
            <CheckIcon size={12} />
          ) : (
            <span className="inline-block h-2.5 w-2.5 rounded-[3px] border border-current" />
          )
        ) : item.icon ? (
          item.icon
        ) : (
          <KindIcon kind={item.kind} />
        )}
      </span>
      <span
        className={`min-w-0 flex-1 ${compact ? 'truncate' : 'line-clamp-2 break-words'} ${
          item.done ? 'line-through' : ''
        }`}
      >
        {label}
      </span>
    </button>
  )
}

// Shared by droppable day cells — clicking an empty area opens the popover.
function useDayDrop(date: string) {
  const { overDay } = useContext(DnDState)
  const { setNodeRef } = useDroppable({ id: `day:${date}` })
  return { setNodeRef, over: overDay === date }
}

function isEmptyAreaClick(e: React.MouseEvent): boolean {
  return !(e.target as HTMLElement).closest('[data-chip],button,a,input')
}

function MonthCell({
  cell,
  items,
  wsId,
  picked,
  onPick,
  onOpenDay,
  onMore,
}: {
  cell: Cell
  items: CalendarEventDTO[]
  wsId: string
  /** phone: the day the list below shows */
  picked: boolean
  onPick: (date: string) => void
  onOpenDay: (date: string, el: HTMLElement) => void
  onMore: (date: string) => void
}) {
  const isPhone = useIsPhone()
  const t = useT()
  const { setNodeRef, over } = useDayDrop(cell.date)
  const full = fmtDate(parseYmd(cell.date), { dateStyle: 'full' })
  const number = `grid h-6 min-w-6 place-items-center rounded-full px-1 text-xs tabular-nums ${
    cell.isToday ? 'bg-accent-fill font-semibold text-white' : cell.inMonth ? 'text-ink' : 'text-sub'
  }`
  if (isPhone)
    return (
      <button
        ref={setNodeRef}
        type="button"
        data-day={cell.date}
        aria-pressed={picked}
        aria-label={`${full}, ${t('calendar.itemCount', { count: items.length })}`}
        onClick={() => onPick(cell.date)}
        className={`flex min-h-[3.25rem] min-w-0 flex-col items-center gap-1 rounded-md pt-1 ${over ? 'bg-accent-soft' : picked ? 'bg-active' : ''}`}
      >
        <span className={number}>{cell.day}</span>
        <span aria-hidden className="flex h-3 items-center gap-0.5">
          {items.slice(0, MAX_DOTS).map((it) => (
            <span key={itemKey(it)} className={`size-1.5 rounded-full ${it.done ? 'bg-sub/50' : KIND_DOT[it.kind]}`} />
          ))}
          {items.length > MAX_DOTS && <span className="text-xs leading-none text-sub">+</span>}
        </span>
      </button>
    )
  const shown = items.slice(0, MAX_CHIPS)
  const overflow = items.length - shown.length
  return (
    <div
      ref={setNodeRef}
      data-day={cell.date}
      onClick={(e) => {
        if (isEmptyAreaClick(e)) onOpenDay(cell.date, e.currentTarget)
      }}
      className={`nd-day group/day flex min-h-[6.5rem] min-w-0 cursor-pointer flex-col gap-0.5 p-1 ${over ? 'bg-accent-soft!' : ''}`}
      data-out={!cell.inMonth || undefined}
    >
      <div className="flex items-center justify-between">
        {/* Day number = button that opens the popover from the keyboard (task/new page/daily) */}
        <button
          type="button"
          onClick={(e) => onOpenDay(cell.date, e.currentTarget.parentElement!.parentElement!)}
          aria-label={t('calendar.dayButton', { date: full })}
          className={`${number} ${cell.isToday ? '' : 'hover:bg-hover'}`}
        >
          {cell.day}
        </button>
        <PlusIcon size={13} className="mr-1 text-sub opacity-0 group-hover/day:opacity-100" aria-hidden />
      </div>
      <div className="flex min-h-0 flex-col gap-0.5">
        {shown.map((it) => (
          <ItemChip key={itemKey(it)} item={it} wsId={wsId} compact />
        ))}
        {overflow > 0 && (
          <button
            type="button"
            onClick={() => onMore(cell.date)}
            title={t('calendar.showWeek')}
            className="self-start rounded px-1.5 text-xs text-sub hover:bg-hover hover:text-ink"
          >
            +{overflow}
          </button>
        )}
      </div>
    </div>
  )
}

// One day of the week view with a mouse: a column whose list is never cut.
function WeekDay({
  date,
  items,
  wsId,
  onOpenDay,
}: {
  date: string
  items: CalendarEventDTO[]
  wsId: string
  onOpenDay: (date: string, el: HTMLElement) => void
}) {
  const t = useT()
  const { setNodeRef, over } = useDayDrop(date)
  const d = parseYmd(date)
  const isToday = date === todayISODate()
  return (
    <div
      ref={setNodeRef}
      data-day={date}
      onClick={(e) => {
        if (isEmptyAreaClick(e)) onOpenDay(date, e.currentTarget)
      }}
      className={`nd-day flex min-h-[60vh] min-w-0 cursor-pointer flex-col gap-1 p-1.5 ${over ? 'bg-accent-soft!' : ''}`}
    >
      <div className="flex items-center justify-center gap-1.5 pb-1">
        <span className="text-xs text-sub">{weekdayNames('short')[d.getDay()]}</span>
        <button
          type="button"
          onClick={(e) => onOpenDay(date, e.currentTarget)}
          aria-label={t('calendar.dayButton', { date: fmtDate(d, { dateStyle: 'full' }) })}
          className={`grid h-6 min-w-6 place-items-center rounded-full px-1 text-xs tabular-nums ${
            isToday ? 'bg-accent-fill font-semibold text-white' : 'text-ink hover:bg-hover'
          }`}
        >
          {d.getDate()}
        </button>
      </div>
      {items.map((it) => (
        <ItemChip key={itemKey(it)} item={it} wsId={wsId} compact={false} />
      ))}
    </div>
  )
}

/** One item of a day's list on a phone. A long press picks it up, to be put on another day. */
function DayRow({ item, wsId }: { item: CalendarEventDTO; wsId: string }) {
  const navigate = useNavigate()
  const t = useT()
  const { activeKey } = useContext(DnDState)
  const key = itemKey(item)
  const draggable = canReschedule(item)
  const { setNodeRef, listeners, attributes } = useDraggable({ id: key, data: { item }, disabled: !draggable })
  return (
    <li>
      <button
        ref={setNodeRef}
        type="button"
        {...(draggable ? { ...attributes, ...listeners } : {})}
        onClick={() => {
          if (Date.now() - lastDragEndAt < 250) return
          navigate(itemHref(wsId, item))
        }}
        className={`nd-row select-none [-webkit-touch-callout:none] ${draggable ? 'touch-manipulation' : ''} ${activeKey === key ? 'opacity-30' : ''}`}
      >
        <span className="flex w-5 shrink-0 justify-center" aria-hidden>
          <span className={`size-2 rounded-full ${item.done ? 'bg-sub/50' : KIND_DOT[item.kind]}`} />
        </span>
        <RowText
          done={item.done}
          title={item.title || t('common.untitled')}
          sub={<span className="truncate">{`${KIND_LABEL[item.kind]} · ${itemSource(item)}`}</span>}
        />
      </button>
    </li>
  )
}

/** Phone: one day as a named group. In the week view it also takes what is dropped on it; in the month the grid does. */
function DayGroup({
  date,
  items,
  wsId,
  drop,
  onOpenDay,
}: {
  date: string
  items: CalendarEventDTO[]
  wsId: string
  drop: boolean
  onOpenDay: (date: string, el: HTMLElement) => void
}) {
  const t = useT()
  const { overDay } = useContext(DnDState)
  const { setNodeRef } = useDroppable({ id: drop ? `day:${date}` : `list:${date}`, disabled: !drop })
  const label = fmtDate(parseYmd(date), { weekday: 'short', month: 'short', day: 'numeric' })
  return (
    <div ref={setNodeRef} data-day-list={date} className={`rounded-lg ${drop && overDay === date ? 'bg-accent-soft' : ''}`}>
      <Group
        title={date === todayISODate() ? `${label} · ${t('common.today')}` : label}
        count={items.length || undefined}
        action={
          <IconButton label={t('calendar.dayButton', { date: label })} onClick={(e) => onOpenDay(date, e.currentTarget)}>
            <PlusIcon size={16} />
          </IconButton>
        }
      >
        {items.length > 0 ? (
          <ul>
            {items.map((it) => (
              <DayRow key={itemKey(it)} item={it} wsId={wsId} />
            ))}
          </ul>
        ) : (
          <button type="button" onClick={(e) => onOpenDay(date, e.currentTarget)} className="nd-row text-sub">
            {t('calendar.emptyDay')}
          </button>
        )}
      </Group>
    </div>
  )
}

/** Which kinds of items show, with the colour each has in the calendar and how many there are. */
function Filters({ counts }: { counts: Record<DateItemKind, number> }) {
  const t = useT()
  const prefs = usePrefs().calendar
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const off = KINDS.filter((k) => !prefs[k]).length + (prefs.showDone ? 0 : 1)
  const filterLabel = off ? t('calendar.filtersOff', { count: off }) : t('calendar.filterLabel')
  const item = (on: boolean, toggle: () => void, mark: React.ReactNode, label: string, count?: number) => (
    <button key={label} type="button" role="menuitemcheckbox" aria-checked={on} onClick={toggle} className="nd-menu-row flex min-h-8 w-full items-center gap-2 text-left text-sm text-ink hover:bg-hover">
      <span className="flex w-5 shrink-0 justify-center text-sub">{mark}</span>
      <span className="min-w-0 flex-1 truncate">
        {label}
        {count !== undefined && <span className="ml-1.5 text-xs tabular-nums text-sub">{count}</span>}
      </span>
      {on && <CheckIcon size={15} className="shrink-0 text-accent" />}
    </button>
  )
  return (
    <span ref={ref} className="flex">
      {/* not an IconButton: the bar over a screen widens its own buttons for a finger, and the two together move the area */}
      <button
        type="button"
        title={filterLabel}
        aria-label={filterLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="nd-icon-btn relative"
      >
        <SlidersIcon size={18} />
        {off > 0 && <span className="absolute right-0.5 top-0.5 size-2 rounded-full bg-accent" />}
      </button>
      {open && (
        <Popover anchorRef={ref} align="end" autoFocus onClose={() => setOpen(false)} className="w-72">
          <div role="menu" aria-label={t('calendar.filterLabel')}>
            {KINDS.map((k) =>
              item(prefs[k], () => setCalendarPref(k, !prefs[k]), <span className={`size-2 rounded-full ${KIND_DOT[k]}`} />, KIND_LABEL[k], counts[k]),
            )}
            <div role="separator" className="nd-menu-sep" />
            {item(prefs.showDone, () => setCalendarPref('showDone', !prefs.showDone), <CheckSquareIcon size={15} />, t('calendar.showDone'))}
          </div>
          <p className="px-2 pb-1 pt-2 text-xs leading-relaxed text-sub [&_code]:whitespace-nowrap">
            {t('calendar.help')} <code>{t('calendar.helpExample1')}</code>, <code>9/30</code>, <code>{t('calendar.helpExample3')}</code>.
          </p>
        </Popover>
      )}
    </span>
  )
}

export function GlobalCalendar() {
  const { wsId } = useParams()
  const ws = wsId ?? ''
  const navigate = useNavigate()
  const t = useT()
  const { openDaily, busy } = useDailyNote(ws)
  const prefs = usePrefs().calendar
  const view = prefs.view
  const isPhone = useIsPhone()
  const quickTask = useQuickTask(ws)
  const createPage = useCreatePage(ws)
  const { reschedule } = useDateItemActions(ws)

  // Anchor date (local YYYY-MM-DD). Month view shows its month; week view shows the week containing it (Sun–Sat).
  const [anchor, setAnchor] = useState(() => todayISODate())
  // Phone: the day pressed in the month. Out of sight after a step to another month, then today or the 1st stands in.
  const [picked, setPicked] = useState(() => todayISODate())

  const { cells, from, to, label } = useMemo(() => {
    const a = parseYmd(anchor)
    const today = todayISODate()
    if (view === 'week') {
      const start = addDays(anchor, -a.getDay())
      const end = addDays(start, 6)
      const out: Cell[] = []
      for (let i = 0; i < 7; i++) {
        const date = addDays(start, i)
        const d = parseYmd(date)
        out.push({ date, day: d.getDate(), inMonth: true, isToday: date === today })
      }
      const s = parseYmd(start)
      const e = parseYmd(end)
      const lbl = fmtWeekRange(s, e, isPhone)
      return { cells: out, from: start, to: end, label: lbl }
    }
    const year = a.getFullYear()
    const month = a.getMonth()
    const startOffset = new Date(year, month, 1).getDay() // 0=Sun … 6=Sat
    const daysInMonth = new Date(year, month + 1, 0).getDate()
    const weeks = Math.ceil((startOffset + daysInMonth) / 7)
    const out: Cell[] = []
    for (let i = 0; i < weeks * 7; i++) {
      // Date(year, month, dayNum) normalizes negative/overflowing dayNum locally → no UTC involved.
      const d = new Date(year, month, 1 - startOffset + i)
      const date = toISODate(d)
      out.push({ date, day: d.getDate(), inMonth: d.getMonth() === month, isToday: date === today })
    }
    return {
      cells: out,
      from: out[0].date,
      to: out[out.length - 1].date,
      label: isPhone ? fmtDate(new Date(year, month, 1), { year: 'numeric', month: 'short' }) : fmtMonthYear(year, month),
    }
  }, [anchor, view, isPhone])

  const calendar = useCalendar(ws, from, to)
  const all = useMemo(() => calendar.data ?? [], [calendar.data])

  // Date → items, after applying the filters (kind, show done)
  const visible = useMemo(
    () => all.filter((ev) => prefs[ev.kind] && (prefs.showDone || !ev.done)),
    [all, prefs],
  )
  const byDate = useMemo(() => {
    const map = new Map<string, CalendarEventDTO[]>()
    for (const ev of visible) {
      const arr = map.get(ev.date)
      if (arr) arr.push(ev)
      else map.set(ev.date, [ev])
    }
    return map
  }, [visible])
  const counts = useMemo(() => {
    const c: Record<DateItemKind, number> = { row: 0, page: 0, daily: 0, task: 0 }
    for (const ev of all) c[ev.kind]++
    return c
  }, [all])

  const step = (dir: 1 | -1) => {
    if (view === 'week') setAnchor((a) => addDays(a, dir * 7))
    else
      setAnchor((a) => {
        const d = parseYmd(a)
        return toISODate(new Date(d.getFullYear(), d.getMonth() + dir, 1))
      })
  }

  // ---- Empty-day popover ----
  const [pop, setPop] = useState<{ date: string; rect: DOMRect | null } | null>(null)
  const onOpenDay = useCallback((date: string, el: HTMLElement) => {
    setPop({ date, rect: el.getBoundingClientRect() })
  }, [])
  const closePop = useCallback(() => setPop(null), [])

  const onQuickTask = async (title: string) => {
    if (!pop) return
    const date = pop.date
    try {
      const r = await quickTask.mutateAsync({ title, date })
      toast({
        message: t('calendar.taskAdded', { title }),
        actionLabel: t('calendar.openDoc'),
        onAction: () =>
          navigate(`/w/${ws}/p/${r.pageId}${r.blockId ? `?block=${encodeURIComponent(r.blockId)}` : ''}`),
      })
    } catch (err) {
      toast({
        message:
          err instanceof Error
            ? t('calendar.taskAddFailedWith', { error: err.message })
            : t('calendar.taskAddFailed'),
      })
      throw err
    }
  }

  const onNewPage = (title: string) => {
    if (!pop || createPage.isPending) return
    const date = pop.date
    // Follows the "New page location" setting — the calendar has no current page, so top level.
    const target = newPageTarget(getPrefs().newPageLocation, undefined)
    createPage.mutate(
      { workspaceId: ws, ...target, title, date },
      {
        onSuccess: (page) => {
          setPop(null)
          navigate(`/w/${ws}/p/${page.id}`)
        },
        onError: (err) => toast({ message: t('calendar.pageCreateFailed', { error: err.message }) }),
      },
    )
  }

  // ---- Drag to reschedule ----
  const sensors = useSensors(
    // Touch needs a long press to drag — so finger scrolling isn't swallowed by chip drags (same rule as AppDnd).
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )
  const [active, setActive] = useState<CalendarEventDTO | null>(null)
  const [overDay, setOverDay] = useState<string | null>(null)
  const onDragStart = (e: DragStartEvent) => {
    setActive((e.active.data.current?.item as CalendarEventDTO | undefined) ?? null)
  }
  const endDrag = () => {
    lastDragEndAt = Date.now()
    setActive(null)
    setOverDay(null)
  }
  const onDragEnd = (e: DragEndEvent) => {
    const item = e.active.data.current?.item as CalendarEventDTO | undefined
    const overId = e.over ? String(e.over.id) : null
    endDrag()
    if (!item || !overId?.startsWith('day:')) return
    void reschedule(item, overId.slice(4))
  }

  const dayProps = { wsId: ws, onOpenDay }
  const today = todayISODate()
  const inSight = (d: string) => cells.some((c) => c.date === d && c.inMonth)
  const day = cells.some((c) => c.date === picked) ? picked : inSight(today) ? today : (cells.find((c) => c.inMonth)?.date ?? from)
  /** the pressed day, then the days after it that have something */
  const listed = view === 'week' ? cells.map((c) => c.date) : [day, ...cells.map((c) => c.date).filter((d) => d > day && byDate.has(d))]
  const lists = isPhone && (
    <div className="flex flex-col gap-4" data-testid="day-lists">
      {listed.map((d) => (
        <DayGroup key={d} date={d} items={byDate.get(d) ?? []} drop={view === 'week'} {...dayProps} />
      ))}
    </div>
  )
  const hasDaily = pop ? all.some((e) => e.kind === 'daily' && e.date === pop.date) : false

  return (
    <div className="nd-ground flex h-full min-h-0 flex-col">
      <ScreenHeader title={<>{t('calendar.title')}{calendar.isFetching && <Spinner size={12} />}</>} actions={<Filters counts={counts} />} />

      <div className="nd-under-bar min-h-0 flex-1 overflow-y-auto">
        <div className="nd-enter mx-auto flex max-w-6xl flex-col gap-3 px-3 pb-16 pt-1 sm:px-6 sm:pt-4">
          {/* the name of the month is never cut: where the row is too narrow, month/week goes under it */}
          <div className="flex flex-wrap items-center gap-x-0.5 gap-y-2">
            <h2 className="shrink-0 pl-2 pr-1 text-base font-semibold text-ink sm:text-lg" aria-live="polite" data-testid="cal-label">
              {label}
            </h2>
            <IconButton label={view === 'week' ? t('calendar.prevWeek') : t('calendar.prevMonth')} onClick={() => step(-1)}>
              <ChevronRightIcon size={18} className="rotate-180" />
            </IconButton>
            <IconButton label={view === 'week' ? t('calendar.nextWeek') : t('calendar.nextMonth')} onClick={() => step(1)}>
              <ChevronRightIcon size={18} />
            </IconButton>
            <Button
              variant="quiet"
              size="sm"
              onClick={() => {
                setAnchor(todayISODate())
                setPicked(todayISODate())
              }}
            >
              {t('common.today')}
            </Button>
            <Segmented
              className="ml-auto shrink-0 max-sm:grow max-sm:*:flex-1"
              label={t('calendar.viewLabel')}
              value={view}
              onChange={(v) => {
                // the week of the day that is being looked at
                if (v === 'week' && isPhone && view === 'month') setAnchor(day)
                setCalendarPref('view', v)
              }}
              options={[
                { value: 'month', label: t('calendar.month') },
                { value: 'week', label: t('calendar.week') },
              ]}
            />
          </div>

          {calendar.isError ? (
            <Notice tone="danger" action={<Button size="sm" onClick={() => void calendar.refetch()}>{t('common.retry')}</Button>}>
              {t('calendar.loadFailed')}
            </Notice>
          ) : (
            <DnDState.Provider value={{ activeKey: active ? itemKey(active) : null, overDay }}>
              <DndContext
                sensors={sensors}
                collisionDetection={underPointer}
                onDragStart={onDragStart}
                onDragOver={(e) => {
                  const overId = e.over ? String(e.over.id) : null
                  setOverDay(overId?.startsWith('day:') ? overId.slice(4) : null)
                }}
                onDragEnd={onDragEnd}
                onDragCancel={endDrag}
              >
                {view === 'month' ? (
                  <div className="nd-panel min-w-0">
                    <div className="grid grid-cols-7 gap-0.5 sm:gap-1">
                      {weekdayNames('short').map((w, i) => (
                        <div key={i} className="py-1 text-center text-xs font-medium text-sub">
                          {w}
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-7 gap-0.5 sm:gap-1" data-testid="month-grid">
                      {cells.map((cell) => (
                        <MonthCell
                          key={cell.date}
                          cell={cell}
                          items={byDate.get(cell.date) ?? []}
                          picked={cell.date === day}
                          onPick={setPicked}
                          onMore={(date) => {
                            setAnchor(date)
                            setCalendarPref('view', 'week')
                          }}
                          {...dayProps}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  !isPhone && (
                    // Seven columns. When narrow, scroll horizontally inside this container only.
                    <div className="nd-panel overflow-x-auto">
                      <div className="grid min-w-[700px] grid-cols-7 gap-1" data-testid="week-grid">
                        {cells.map((cell) => (
                          <WeekDay key={cell.date} date={cell.date} items={byDate.get(cell.date) ?? []} {...dayProps} />
                        ))}
                      </div>
                    </div>
                  )
                )}
                {lists}
                <DragOverlay dropAnimation={null} modifiers={[atPointer]}>
                  {active ? (
                    <div className={`w-fit max-w-[200px] truncate rounded-md px-2 py-1 text-xs shadow-lg ${KIND_CHIP[active.kind]}`}>
                      {active.title || t('common.untitled')}
                    </div>
                  ) : null}
                </DragOverlay>
              </DndContext>
            </DnDState.Provider>
          )}
        </div>
      </div>

      {pop && (
        <DayPopover
          key={pop.date}
          date={pop.date}
          anchor={pop.rect}
          sheet={isPhone}
          hasDaily={hasDaily}
          busy={busy || createPage.isPending}
          onClose={closePop}
          onQuickTask={onQuickTask}
          onNewPage={onNewPage}
          onOpenDaily={() => {
            const d = pop.date
            setPop(null)
            openDaily(d)
          }}
        />
      )}
    </div>
  )
}
