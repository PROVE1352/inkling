import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { FlowState } from '@inkling/shared'
import { useT } from '../../i18n'
import { closesLoop, FLOW_SIZE, flowCurve, flowPath, planFlow, type FlowPlan } from '../../lib/flowLayout'
import { withTaken } from '../../lib/flowTaken'
import { useClaimClock } from '../../lib/rowClaim'
import { useHoldRows } from '../../lib/rowsNotices'
import { FitIcon, XIcon } from '../Icons'
import { Button } from '../ui/Button'
import { FLOW_WORD, FlowCard, FlowMark, type FlowTask } from './FlowCard'
import './flow.css'

// The picture of a flow (docs/adr/3174-*): cards in stages from left to right, the lines between them, and, where the order may be
// changed, a line pulled from the end of one card to another. The same picture stands on a database and under a goal of the team's agents.

const { w: W } = FLOW_SIZE
/** A title of two lines makes the card taller by one (FlowCard.tsx). */
const LINE = 19
const TITLE_W = W - 24
let pen: CanvasRenderingContext2D | null | undefined
/** Whether the title fits on one line; a little off, it is cut, never outside the card. */
function heightOf(title: string): number {
  if (pen === undefined) {
    pen = document.createElement('canvas').getContext('2d')
    if (pen) pen.font = `500 14px ${getComputedStyle(document.body).fontFamily}`
  }
  return FLOW_SIZE.h + (pen && pen.measureText(title).width > TITLE_W ? LINE : 0)
}
/** Cards without a place in the order drawn at once. */
const LOOSE_PAGE = 60
/** Smaller than this nothing can be read. */
const MIN_SCALE = 0.35
/** Around the picture, both sides together (flow.css: 1rem). */
const PADDING = 32
const COUNTED: FlowState[] = ['doing', 'ready', 'waiting', 'blocked', 'review', 'done']
const lineKey = (l: { from: string; to: string }) => `${l.from} ${l.to}`

const Lines = memo(function Lines({
  plan,
  done,
  path,
  dimmed,
  chosen,
  onChoose,
}: {
  plan: FlowPlan
  done: ReadonlySet<string>
  path: ReturnType<typeof flowPath> | null
  /** One state is picked out: the lines step back. */
  dimmed: boolean
  chosen: string | null
  onChoose?: (key: string) => void
}) {
  const curves = useMemo(() => plan.lines.map((l) => ({ l, key: lineKey(l), d: flowCurve(l, plan.places).d })), [plan])
  return (
    <svg className="nd-flow-lines" width={plan.width} height={plan.height} aria-hidden>
      {curves.map(({ l, key, d }) => {
        const lit = key === chosen || (!!path && ((path.up.has(l.from) && path.up.has(l.to)) || (path.down.has(l.from) && path.down.has(l.to))))
        return (
          <g key={key} data-line={key}>
            {onChoose && <path className="nd-flow-hit" d={d} onClick={() => onChoose(key)} />}
            <path className="nd-flow-line" d={d} data-met={done.has(l.from) || undefined} data-lit={lit || undefined} data-dim={(!lit && (!!path || dimmed)) || undefined} />
          </g>
        )
      })}
    </svg>
  )
})

/** The element that scrolls up and down around this one. */
function scrollerOf(el: HTMLElement): HTMLElement {
  for (let x = el.parentElement; x; x = x.parentElement) if (x.scrollHeight > x.clientHeight && /auto|scroll/.test(getComputedStyle(x).overflowY)) return x
  return document.documentElement
}

/** Follows the pointer until it is let go. */
function follow(el: HTMLElement, pointerId: number, move: (e: PointerEvent) => void, end: (e: PointerEvent) => void): void {
  el.setPointerCapture(pointerId)
  const stop = (e: PointerEvent) => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', stop)
    el.removeEventListener('pointercancel', stop)
    end(e)
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', stop)
  el.addEventListener('pointercancel', stop)
}

export function FlowGraph({
  tasks: given,
  onOpen,
  onLink,
  onUnlink,
  onLoop,
  bare = false,
}: {
  tasks: FlowTask[]
  onOpen: (id: string) => void
  /** `to` comes after `from`. Omitted: the order is only shown. */
  onLink?: (from: string, to: string) => void
  onUnlink?: (from: string, to: string) => void
  /** Let go over a card that already comes before the one it was pulled from. */
  onLoop?: () => void
  /** Under a goal: the picture alone. */
  bare?: boolean
}) {
  const t = useT()
  const clock = useClaimClock()
  const tasks = useMemo(() => withTaken(given, t('flow.taken'), clock), [given, t, clock])
  // Only a changed order moves the cards, not a changed status.
  const shape = tasks.map((x) => `${x.id}:${x.title}:${x.after.join()}`).join('|')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const items = useMemo(() => tasks.map(({ id, title, after }) => ({ id, after, h: heightOf(title) })), [shape])
  const tall = useMemo(() => new Map(items.map((i) => [i.id, i.h])), [items])
  const plan = useMemo(() => planFlow(items), [items])
  const byId = useMemo(() => new Map(tasks.map((x) => [x.id, x])), [tasks])
  const done = useMemo(() => new Set(tasks.filter((x) => x.state === 'done').map((x) => x.id)), [tasks])

  const [looked, setLooked] = useState<string | null>(null)
  const [state, setState] = useState<FlowState | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [more, setMore] = useState(LOOSE_PAGE)
  const path = useMemo(() => (looked && plan.places.has(looked) ? flowPath(items, looked) : null), [items, plan, looked])

  // the caller's functions change with every render; the cards must not
  const live = useRef({ items, onOpen, onLink, onLoop })
  live.current = { items, onOpen, onLink, onLoop }
  const open = useCallback((id: string) => live.current.onOpen(id), [])

  // ---- size: as it is, or all of it in the window ----
  const box = useRef<HTMLDivElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const drawn = plan.lines.length > 0
  const [room, setRoom] = useState({ w: 0, h: 0, column: 0 })
  const [fit, setFit] = useState(false)
  useLayoutEffect(() => {
    const el = pane.current
    if (!el) return
    const measure = () => setRoom({ w: el.clientWidth - PADDING, h: Math.max(240, window.innerHeight - 200), column: box.current?.clientWidth ?? 0 })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [drawn])
  // opened, it stands where the work is, not at what was done long ago
  const placed = useRef(false)
  useLayoutEffect(() => {
    if (placed.current || !pane.current || !drawn) return
    placed.current = true
    const at = plan.stages.findIndex((ids) => ids.some((id) => !done.has(id)))
    if (at > 1) pane.current.scrollLeft = (at - 1) * (W + FLOW_SIZE.gapX)
  }, [drawn, plan, done])
  const whole = room.w > 0 && drawn ? Math.min(1, room.w / plan.width, room.h / plan.height) : 1
  const scale = fit ? Math.max(MIN_SCALE, whole) : 1

  // ---- a line pulled from one card to another ----
  const [pull, setPull] = useState<{ from: string; refused: ReadonlySet<string> } | null>(null)
  useHoldRows(pull !== null)
  const [over, setOver] = useState<string | null>(null)
  const thread = useRef<SVGPathElement>(null)
  const onPull = useCallback((e: ReactPointerEvent<HTMLElement>, from: string) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const end = e.currentTarget.getBoundingClientRect()
    let x = end.left + end.width / 2
    const y = end.top + end.height / 2
    let px = x
    let py = y
    const refused = flowPath(live.current.items, from).up
    setPull({ from, refused })
    setLooked(null)
    setChosen(null)
    const at = () => document.elementFromPoint(px, py)?.closest<HTMLElement>('[data-flow-id]')?.dataset.flowId ?? null
    const draw = () => {
      const bend = Math.max(24, Math.abs(px - x) / 2)
      thread.current?.setAttribute('d', `M${x} ${y}C${x + bend} ${y} ${px - bend} ${py} ${px} ${py}`)
      const id = at()
      setOver(id && !refused.has(id) ? id : null)
    }
    // held at the edge, the picture moves on under it
    const timer = window.setInterval(() => {
      const p = pane.current
      if (!p) return
      const r = p.getBoundingClientRect()
      const by = px > r.right - 48 ? 14 : px < r.left + 48 ? -14 : 0
      if (!by) return
      const was = p.scrollLeft
      p.scrollLeft += by
      if (p.scrollLeft === was) return
      x -= p.scrollLeft - was
      draw()
    }, 16)
    follow(
      e.currentTarget,
      e.pointerId,
      (ev) => {
        px = ev.clientX
        py = ev.clientY
        draw()
      },
      (ev) => {
        window.clearInterval(timer)
        setPull(null)
        setOver(null)
        const to = ev.type === 'pointerup' ? at() : null
        const now = live.current
        if (!to || to === from || now.items.find((i) => i.id === to)?.after.includes(from)) return
        if (closesLoop(now.items, from, to)) now.onLoop?.()
        else now.onLink?.(from, to)
      },
    )
  }, [])

  // ---- the ground is taken and moved ----
  const [panning, setPanning] = useState(false)
  const wide = plan.width * scale > room.w
  const onGround = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target instanceof Element && e.target.closest('[data-flow-id], .nd-flow-hit, .nd-flow-cut')) return
    setChosen(null)
    const el = pane.current
    if (e.pointerType !== 'mouse' || e.button !== 0 || !el) return
    const outer = scrollerOf(el)
    const from = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: outer.scrollTop }
    setPanning(true)
    follow(
      el,
      e.pointerId,
      (ev) => {
        el.scrollLeft = from.left - (ev.clientX - from.x)
        outer.scrollTop = from.top - (ev.clientY - from.y)
      },
      () => setPanning(false),
    )
  }

  // ---- a chosen line can be taken away ----
  const line = chosen ? plan.lines.find((l) => lineKey(l) === chosen) : undefined
  const cut = () => {
    if (!line) return
    setChosen(null)
    onUnlink?.(line.from, line.to)
  }
  useEffect(() => {
    if (!line) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setChosen(null)
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !(e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"]'))) {
        e.preventDefault()
        cut()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const mid = line && flowCurve(line, plan.places).mid

  const isDim = (x: FlowTask) => (pull ? pull.from !== x.id && pull.refused.has(x.id) : path ? !path.up.has(x.id) && !path.down.has(x.id) : !!state && x.state !== state)
  const card = (x: FlowTask, place?: { x: number; y: number }) => (
    <FlowCard key={x.id} task={x} x={place?.x} y={place?.y} w={W} h={tall.get(x.id)!} dim={isDim(x)} over={over === x.id} from={pull?.from === x.id} onOpen={open} onLook={setLooked} onPull={onLink ? onPull : undefined} />
  )
  const counts = COUNTED.map((s) => ({ s, n: tasks.filter((x) => x.state === s).length })).filter((c) => c.n)
  const loose = plan.loose.map((id) => byId.get(id)!)

  return (
    <div ref={box} data-testid="flow">
      {!bare && (
        <div className="mb-1.5 flex min-h-8 items-center gap-0.5 overflow-x-auto" data-print-hide>
          {counts.map(({ s, n }) => (
            <button key={s} type="button" className="nd-flow-count" aria-pressed={state === s} data-flow-count={s} onClick={() => setState(state === s ? null : s)}>
              <FlowMark state={s} />
              {t(FLOW_WORD[s])}
              <span className="font-medium tabular-nums text-ink">{n}</span>
            </button>
          ))}
          {(whole < 1 || fit) && (
            <Button size="sm" variant="quiet" className="ml-auto shrink-0" aria-pressed={fit} data-testid="flow-fit" onClick={() => setFit(!fit)}>
              <FitIcon size={14} /> {fit ? t('flow.actualSize') : t('flow.fit')}
            </Button>
          )}
        </div>
      )}
      {drawn && (
        <div className="nd-flow" data-wide={plan.width + PADDING > room.column || undefined}>
          <div ref={pane} className="nd-flow-pane" data-testid="flow-pane" data-pan={wide ? (panning ? 'on' : 'off') : undefined} onPointerDown={onGround}>
            <div style={{ width: plan.width * scale, height: plan.height * scale }}>
              <div className="relative origin-top-left" style={{ width: plan.width, height: plan.height, transform: scale === 1 ? undefined : `scale(${scale})` }}>
                <Lines plan={plan} done={done} path={path} dimmed={!!state} chosen={chosen} onChoose={onUnlink ? setChosen : undefined} />
                {plan.stages.flat().map((id) => card(byId.get(id)!, plan.places.get(id)))}
                {mid && (
                  <button type="button" className="nd-flow-cut" style={{ left: mid.x, top: mid.y }} aria-label={t('flow.unlink')} title={t('flow.unlink')} data-testid="flow-unlink" onClick={cut}>
                    <XIcon size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {!bare && loose.length > 0 && (
        <section className={drawn ? 'mt-4' : ''} data-testid="flow-loose">
          <div className="nd-label px-0!">
            {t('flow.loose')} <span className="tabular-nums">{loose.length}</span>
          </div>
          {!drawn && onLink && <p className="mb-2 text-xs text-sub">{t('flow.howTo')}</p>}
          <div className="nd-flow flex flex-wrap gap-3 p-4">{loose.slice(0, more).map((x) => card(x))}</div>
          {loose.length > more && (
            <button type="button" className="nd-grid-new" onClick={() => setMore(more + LOOSE_PAGE)}>
              {t('flow.more', { count: Math.min(LOOSE_PAGE, loose.length - more) })}
            </button>
          )}
        </section>
      )}
      {pull &&
        createPortal(
          <svg className="nd-flow-pull" aria-hidden>
            <path ref={thread} />
          </svg>,
          document.body,
        )}
    </div>
  )
}
