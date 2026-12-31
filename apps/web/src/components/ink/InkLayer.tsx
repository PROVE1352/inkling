import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQueryClient } from '@tanstack/react-query'
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { INK_CANVAS_WIDTH } from '@inkling/shared'
import type { InkDTO, InkStroke } from '@inkling/shared'
import { ApiError, qk, usePageInk, useSaveInk } from '../../api'
import { isDarkInk, pictureRects, strokeBox, touches } from '../../lib/inkColor'
import type { Rect } from '../../lib/inkColor'
import { strokeHit, strokePath } from '../../lib/inkStroke'
import { canSaveInk, inkSaveDelay, mergeConflict, mergeLoaded, mergeNewer, unanswered } from '../../lib/inkSync'
import type { InkBase } from '../../lib/inkSync'
import { openInkJournal } from '../../lib/offline/inkJournal'
import type { InkJournal } from '../../lib/offline/inkJournal'
import { toast } from '../../lib/toast'
import { InkToolbar } from './InkToolbar'
import type { InkSettings } from './InkToolbar'
import { useCommand } from '../../lib/shortcuts'
import { targetKind } from '../../lib/shortcuts/keys'
import { t } from '../../i18n'

// Ink layer overlaid on the page body. Like PDF annotations it is not anchored to blocks: the body
// column is treated as a sheet of "paper" INK_CANVAS_WIDTH wide, and strokes are stored in that
// coordinate system. When a narrow screen shrinks the column, the whole layer scales with it (viewBox).
//
// Input rules: pen and mouse draw, fingers scroll.
// The layer's touch-action must still be 'none' — with pan-y, Android Chrome also takes S Pen drags
// as scroll gestures, so only the first point lands and pointercancel cuts the stroke.
// With browser scrolling off, finger scrolling is driven manually below (with inertia).
// The S Pen's back-end eraser (button 5 / buttons 32) erases regardless of the selected tool.

/** Strokes whose save got no answer, for the next time the pen is out on that page (docs/adr/3007-*). With the queries: signing out clears it. */
type Unsent = { strokes: InkStroke[]; base: InkBase; journal?: InkJournal }
/** Pauses before a save without an answer is tried again: a server that restarts gives no `online`. */
const RETRY_MS = [3_000, 6_000, 12_000, 30_000, 60_000]
const unsentKey = (pageId: string) => ['inkUnsent', pageId]

const ERASER_RADIUS = 10
/** How long the pen writes before the page's ink has loaded; after that it waits (docs/adr/2781-*). */
const LOAD_GRACE_MS = 5000
const LOAD_RETRY_MS = 10_000
/** Finger-scroll inertia — per-frame decay and stop threshold (px/frame) */
const INERTIA_FRICTION = 0.94
const INERTIA_STOP = 0.3

type Action =
  | { type: 'add'; stroke: InkStroke }
  | { type: 'erase'; strokes: { index: number; stroke: InkStroke }[] }

// The outline of a stored stroke never changes, and the layer renders on every frame while the pen writes.
const outlines = new WeakMap<number[], string>()
function storedPath(s: InkStroke): string {
  let d = outlines.get(s.points)
  if (d === undefined) outlines.set(s.points, (d = strokePath(s.points, s.size)))
  return d
}

function newId(): string {
  return crypto.randomUUID()
}

export function InkLayer({
  pageId,
  columnRef,
  containerRef,
  onClose,
}: {
  pageId: string
  /** Body column the ink sits on (measured) */
  columnRef: RefObject<HTMLElement | null>
  /** Scroll container — ink is absolutely positioned in its content coordinates */
  containerRef: RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  const ink = usePageInk(pageId)
  const saveInk = useSaveInk(pageId)
  const queryClient = useQueryClient()

  const [strokes, setStrokes] = useState<InkStroke[]>([])
  const [settings, setSettings] = useState<InkSettings>({
    tool: 'pen',
    color: '#ef4444',
    size: 3,
  })
  // Stroke being drawn — not added to strokes until committed.
  const [draft, setDraft] = useState<number[] | null>(null)

  const draftRef = useRef<number[]>([])
  const drawingRef = useRef(false)
  const erasingRef = useRef(false)
  const historyRef = useRef<Action[]>([])
  const rafRef = useRef<number | undefined>(undefined)
  const dirtyRef = useRef(false)
  const saveTimerRef = useRef<number | undefined>(undefined)
  const strokesRef = useRef<InkStroke[]>([])
  strokesRef.current = strokes

  // Finger-scroll (handled manually) state
  const panRef = useRef<{ id: number; lastY: number; lastT: number; v: number } | null>(null)
  const inertiaRef = useRef<number | undefined>(undefined)

  // Copy the strokes loaded from the server into local state once (local is the truth afterwards).
  // Strokes drawn before the GET answered are kept on top of the server's list, and a save that was
  // waiting for the base version goes out now (docs/adr/1340-*).
  const loadedRef = useRef(false)
  useEffect(() => {
    if (loadedRef.current || !ink.data) return
    loadedRef.current = true
    const unsent = queryClient.getQueryData<Unsent>(unsentKey(pageId))
    if (unsent) {
      strokesRef.current = mergeLoaded(unsent.strokes, strokesRef.current)
      setStrokes(strokesRef.current)
      baseRef.current = unsent.base
      if (unsent.journal) journalRef.current = unsent.journal
      queryClient.removeQueries({ queryKey: unsentKey(pageId) })
      dirtyRef.current = true
      saveTimerRef.current = window.setTimeout(() => flushRef.current(), 0) // after the effect below took newer ink
      return
    }
    const merged = mergeLoaded(ink.data.strokes, strokesRef.current)
    strokesRef.current = merged
    setStrokes(merged)
    baseRef.current = { updatedAt: ink.data.updatedAt, ids: new Set(ink.data.strokes.map((s) => s.id)) }
    if (dirtyRef.current) flushRef.current()
  }, [ink.data, pageId, queryClient])
  // Nothing is saved until a load succeeds (a save without the base version would overwrite the page's
  // strokes), so a pen that kept writing would only collect strokes that are lost when the layer closes.
  // A short gap is bridged: strokes of the first seconds are merged when the ink arrives.
  const [graceOver, setGraceOver] = useState(false)

  // Newer ink from another device or member while the layer is open (docs/adr/2813-*). It waits for the pen
  // to be lifted and for our own save, whose answer it may be; then strokes of theirs are added, what
  // they erased goes, and changes here that are not saved yet stay and are saved on top of their version.
  const newerRef = useRef<InkDTO | null>(null)
  const applyNewer = useCallback(() => {
    const server = newerRef.current
    if (!server || drawingRef.current || erasingRef.current || inFlightRef.current || !baseRef.current) return
    newerRef.current = null
    const merged = mergeNewer(server, strokesRef.current, baseRef.current)
    if (!merged) return
    baseRef.current = merged.base
    journalRef.current.settled()
    strokesRef.current = merged.strokes
    setStrokes(merged.strokes)
    // What a failed save left behind: the server answers again
    if (dirtyRef.current) {
      keepRef.current()
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = window.setTimeout(() => flushRef.current(), 0)
    }
  }, [])
  useEffect(() => {
    if (!loadedRef.current || !ink.data) return
    newerRef.current = ink.data
    applyNewer()
  }, [ink.data, applyNewer])
  useEffect(() => {
    const id = window.setTimeout(() => setGraceOver(true), LOAD_GRACE_MS)
    return () => window.clearTimeout(id)
  }, [])
  const blocked = graceOver && !ink.data
  const loadError = ink.error instanceof ApiError && ink.error.status < 500 // asking again will not help
  const refetchInk = ink.refetch
  useEffect(() => {
    if (!blocked || loadError) return
    // A request that is still running is left alone (a slow line would never finish otherwise).
    const id = window.setInterval(() => void refetchInk(), LOAD_RETRY_MS)
    return () => window.clearInterval(id)
  }, [blocked, loadError, refetchInk])
  const retryLoad = async () => {
    // asked for by hand: drop a request that hangs and send a new one
    await queryClient.cancelQueries({ queryKey: qk.ink(pageId) })
    void refetchInk()
  }

  // Portal target (scroll container) — the ref is empty on the first render, so it is lifted into state.
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setPortalHost(containerRef.current), [containerRef])

  // ---- Layer position/size measurement -----------------------------------
  // Measures the column in the container's content coordinates (scroll included) and overlays it.
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 })
  // Pictures under the ink: over them black ink stays black on a dark page too (docs/adr/2922-*).
  const [pictures, setPictures] = useState<Rect[]>([])
  const clipId = useId()

  const measure = useCallback(() => {
    const column = columnRef.current
    const container = containerRef.current
    if (!column || !container) return
    const c = container.getBoundingClientRect()
    const r = column.getBoundingClientRect()
    const top = r.top - c.top + container.scrollTop
    setBox({
      left: r.left - c.left + container.scrollLeft,
      top,
      width: r.width,
      // Extend down to the bottom of the screen even for a short body — like jotting in a page margin.
      height: Math.max(r.height, container.clientHeight - top),
    })
    setPictures(r.width > 0 ? pictureRects(column, r.width / INK_CANVAS_WIDTH) : [])
  }, [columnRef, containerRef])

  useLayoutEffect(() => {
    measure()
    const column = columnRef.current
    const container = containerRef.current
    if (!column) return
    // Body height changes late (images loading, fonts applying) → observe and follow it.
    const ro = new ResizeObserver(measure)
    ro.observe(column)
    if (container) ro.observe(container)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [measure, columnRef, containerRef])

  // Logical coordinate scale — when the column is narrower than the reference width, draw scaled down.
  const scale = box.width > 0 ? box.width / INK_CANVAS_WIDTH : 1
  const viewHeight = scale > 0 ? box.height / scale : box.height

  // ---- Save (debounced) --------------------------------------------------
  // At most one PUT in flight (docs/adr/0854-*): the PUT replaces the whole stroke list, so two
  // overlapping requests can finish out of order and the older list wins on the server. While one
  // is in flight, changes only mark the layer dirty; when it settles, the *latest* strokes go out
  // in a single follow-up request (coalescing everything drawn meanwhile). A failed request keeps
  // the layer dirty and is not retried in a loop — the next stroke or unmount sends the latest.
  // mutateAsync (not mutate callbacks): the follow-up must still run if the layer unmounted.
  //
  // Two devices (docs/adr/0815-*): each PUT carries the server version the local strokes are based
  // on. On 412 INK_CONFLICT the server's strokes are merged with the local changes since that base
  // (strokes added here are kept, strokes erased here are dropped) and the save is sent again.
  const inFlightRef = useRef(false)
  const triesRef = useRef(0)
  const mountedRef = useRef(true)
  // Whose strokes these are. A save outlives the layer, and signing out does not wait for it: what is left of it may
  // not be kept or sent once somebody else, or nobody, is signed in in this tab (docs/adr/3007-*).
  const meRef = useRef(queryClient.getQueryData<{ id: string }>(qk.me)?.id)
  // undefined until the first load: nothing is sent before that (docs/adr/1340-*); the load effect
  // flushes what was drawn meanwhile.
  const baseRef = useRef<InkBase | undefined>(undefined)
  const conflictsRef = useRef(0)
  // What the server has not answered for, on this device too (docs/adr/3112-*): a reload or a closed tab does not lose it.
  const [firstJournal] = useState(() => openInkJournal(meRef.current, pageId))
  const journalRef = useRef(firstJournal)
  const keepRef = useRef(() => journalRef.current.keep(() => ({ strokes: strokesRef.current, base: baseRef.current })))
  const flush = useCallback(() => {
    window.clearTimeout(saveTimerRef.current)
    if (!dirtyRef.current || inFlightRef.current || !canSaveInk(baseRef.current)) return
    const mine = () => queryClient.getQueryData<{ id: string }>(qk.me)?.id === meRef.current
    if (!mine()) return
    dirtyRef.current = false
    inFlightRef.current = true
    let failed = false
    const sent = strokesRef.current
    const journal = journalRef.current
    const notDone = journal.trying({ strokes: sent, base: baseRef.current })
    saveInk
      .mutateAsync({ strokes: sent, expectedUpdatedAt: baseRef.current.updatedAt })
      .then((saved) => {
        conflictsRef.current = 0
        triesRef.current = 0
        if (mine()) queryClient.removeQueries({ queryKey: unsentKey(pageId) })
        baseRef.current = { updatedAt: saved.updatedAt, ids: new Set(sent.map((s) => s.id)) }
        journal.drop()
        if (dirtyRef.current) keepRef.current()
      })
      .catch((err) => {
        const server = mine() && err instanceof ApiError && err.status === 412 ? (err.details.ink as InkDTO | undefined) : undefined
        if (err instanceof ApiError && err.status > 0 && err.status < 500) notDone()
        if (server && baseRef.current) {
          // what was undone while this save was on its way counts as undone too (docs/adr/3007-*)
          const { ids, unsure } = unanswered(baseRef.current, sent)
          const merged = mergeConflict(server.strokes, strokesRef.current, ids, unsure)
          baseRef.current = { updatedAt: server.updatedAt, ids: new Set(server.strokes.map((s) => s.id)) }
          journal.settled()
          strokesRef.current = merged
          setStrokes(merged)
          dirtyRef.current = true // the finally block sends the merged list right away
          keepRef.current()
          if (++conflictsRef.current > 3) {
            // somebody writes faster than we do: a moment later, on the version we have now
            failed = true
            window.clearTimeout(saveTimerRef.current)
            saveTimerRef.current = window.setTimeout(() => flushRef.current(), 1000)
          }
          return
        }
        failed = true
        dirtyRef.current = true
        if (!mine()) return
        // No answer: the save may have been done all the same (docs/adr/3007-*). A refusal says that it was not, and "too
        // many requests" passes.
        const refused = err instanceof ApiError && err.status > 0 && err.status < 500
        if (baseRef.current && (!refused || err.status === 429)) {
          if (!refused) baseRef.current = unanswered(baseRef.current, sent)
          queryClient.setQueryDefaults(['inkUnsent'], { gcTime: Infinity, structuralSharing: false })
          const kept = queryClient.setQueryData<Unsent>(unsentKey(pageId), { strokes: strokesRef.current, base: baseRef.current, journal })
          window.clearTimeout(saveTimerRef.current)
          // goes on after the pen was put away, until another layer of this page has taken it over
          saveTimerRef.current = window.setTimeout(
            () => {
              if (mountedRef.current || queryClient.getQueryData(unsentKey(pageId)) === kept) flushRef.current()
            },
            RETRY_MS[Math.min(triesRef.current, RETRY_MS.length - 1)],
          )
          if (triesRef.current++) return // said once
        }
        toast({ message: t('ink.saveFailed') })
      })
      .finally(() => {
        inFlightRef.current = false
        applyNewer()
        if (!failed && dirtyRef.current) flushRef.current()
      })
  }, [saveInk, applyNewer, queryClient, pageId])

  const markDirty = useCallback(() => {
    dirtyRef.current = true
    keepRef.current()
    window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(flush, inkSaveDelay(strokesRef.current.length))
    // Load failed earlier: try again, the load effect then sends what is pending.
    if (!loadedRef.current && ink.isError) void refetchInk()
  }, [flush, ink.isError, refetchInk])

  // On unmount (ink mode off, page change) flush pending changes immediately.
  const flushRef = useRef(flush)
  flushRef.current = flush
  useEffect(() => {
    mountedRef.current = true
    const onHide = () => flushRef.current()
    window.addEventListener('pagehide', onHide)
    window.addEventListener('online', onHide) // what could not be sent goes when the connection is back
    return () => {
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('online', onHide)
      window.clearTimeout(saveTimerRef.current)
      mountedRef.current = false
      flushRef.current()
    }
  }, [])

  // ---- Coordinate conversion ---------------------------------------------
  const toLocal = useCallback(
    (clientX: number, clientY: number) => {
      const column = columnRef.current
      if (!column) return { x: 0, y: 0 }
      const r = column.getBoundingClientRect()
      const s = r.width > 0 ? r.width / INK_CANVAS_WIDTH : 1
      return { x: (clientX - r.left) / s, y: (clientY - r.top) / s }
    },
    [columnRef],
  )

  // ---- Eraser -------------------------------------------------------------
  // Set when a gesture erased something — only then does lifting the eraser save.
  const erasedRef = useRef(false)
  const eraseAt = useCallback((x: number, y: number) => {
    const removed: { index: number; stroke: InkStroke }[] = []
    const next = strokesRef.current.filter((s, index) => {
      if (!strokeHit(s.points, x, y, ERASER_RADIUS + s.size / 2)) return true
      removed.push({ index, stroke: s })
      return false
    })
    if (removed.length === 0) return
    historyRef.current.push({ type: 'erase', strokes: removed })
    // Pointer moves can arrive twice before React renders; the next one must see this result.
    strokesRef.current = next
    erasedRef.current = true
    setStrokes(next)
  }, [])

  // ---- Finger scroll (manual, since browser gestures are off) ------------
  const stopInertia = useCallback(() => {
    if (inertiaRef.current !== undefined) {
      window.cancelAnimationFrame(inertiaRef.current)
      inertiaRef.current = undefined
    }
  }, [])

  const panStart = (e: ReactPointerEvent) => {
    stopInertia()
    panRef.current = { id: e.pointerId, lastY: e.clientY, lastT: performance.now(), v: 0 }
  }

  const panMove = (e: ReactPointerEvent) => {
    const pan = panRef.current
    const container = containerRef.current
    if (!pan || pan.id !== e.pointerId || !container) return
    const now = performance.now()
    const dy = e.clientY - pan.lastY
    const dt = Math.max(1, now - pan.lastT)
    container.scrollTop -= dy
    // Convert to distance per frame (≈16 ms) and use it directly for inertia.
    pan.v = (dy / dt) * 16
    pan.lastY = e.clientY
    pan.lastT = now
  }

  const panEnd = (e: ReactPointerEvent) => {
    const pan = panRef.current
    if (!pan || pan.id !== e.pointerId) return
    panRef.current = null
    let v = pan.v
    if (Math.abs(v) < 0.5) return
    const step = () => {
      const container = containerRef.current
      if (!container) return
      container.scrollTop -= v
      v *= INERTIA_FRICTION
      inertiaRef.current =
        Math.abs(v) > INERTIA_STOP ? window.requestAnimationFrame(step) : undefined
    }
    inertiaRef.current = window.requestAnimationFrame(step)
  }

  useEffect(() => stopInertia, [stopInertia])

  // Safety net: block touch scrolling entirely while a stroke is being drawn, so the stroke
  // survives even in environments that ignore touch-action and take the gesture.
  // (preventDefault only works with passive:false)
  useEffect(() => {
    const host = containerRef.current
    if (!host) return
    const block = (e: TouchEvent) => {
      if (drawingRef.current || erasingRef.current) e.preventDefault()
    }
    host.addEventListener('touchmove', block, { passive: false })
    return () => host.removeEventListener('touchmove', block)
  }, [containerRef])

  // ---- Pointer ------------------------------------------------------------
  const isDrawingPointer = (e: ReactPointerEvent) =>
    e.pointerType === 'pen' || e.pointerType === 'mouse'

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      panStart(e)
      return
    }
    if (!isDrawingPointer(e)) return
    e.preventDefault()
    if (blocked) return
    e.currentTarget.setPointerCapture(e.pointerId)

    const { x, y } = toLocal(e.clientX, e.clientY)
    // The S Pen's back-end eraser erases regardless of the tool setting.
    const eraserTip = e.button === 5 || (e.buttons & 32) !== 0
    if (settings.tool === 'eraser' || eraserTip) {
      erasingRef.current = true
      erasedRef.current = false
      eraseAt(x, y)
      return
    }

    drawingRef.current = true
    draftRef.current = [x, y, e.pressure || 0.5]
    setDraft(draftRef.current)
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      panMove(e)
      return
    }
    if (!isDrawingPointer(e)) return

    if (erasingRef.current) {
      const { x, y } = toLocal(e.clientX, e.clientY)
      eraseAt(x, y)
      return
    }
    if (!drawingRef.current) return
    e.preventDefault()

    // The browser delivers one event per frame, but the S Pen reports several in between.
    // Unpack all coalesced events so fast strokes don't come out jagged.
    const native = e.nativeEvent as PointerEvent & {
      getCoalescedEvents?: () => PointerEvent[]
    }
    const events =
      typeof native.getCoalescedEvents === 'function'
        ? native.getCoalescedEvents()
        : [native]
    for (const ev of events.length > 0 ? events : [native]) {
      const { x, y } = toLocal(ev.clientX, ev.clientY)
      draftRef.current.push(x, y, ev.pressure || 0.5)
    }

    // Re-rendering on every event lags behind fast hands → only once per frame.
    if (rafRef.current === undefined) {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = undefined
        setDraft([...draftRef.current])
      })
    }
  }

  const endStroke = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      panEnd(e)
      return
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (erasingRef.current) {
      erasingRef.current = false
      if (erasedRef.current) markDirty()
      erasedRef.current = false
      applyNewer()
      return
    }
    if (!drawingRef.current) return
    drawingRef.current = false

    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = undefined
    }

    const points = draftRef.current
    draftRef.current = []
    setDraft(null)
    if (points.length < 3) {
      applyNewer()
      return
    }

    const stroke: InkStroke = {
      id: newId(),
      tool: settings.tool === 'highlighter' ? 'highlighter' : 'pen',
      color: settings.color,
      size: settings.tool === 'highlighter' ? settings.size * 5 : settings.size,
      points: points.map((n) => Math.round(n * 10) / 10),
    }
    historyRef.current.push({ type: 'add', stroke })
    // The ref moves with the state: newer ink applied before the next render must see this stroke.
    strokesRef.current = [...strokesRef.current, stroke]
    setStrokes(strokesRef.current)
    markDirty()
    applyNewer()
  }

  // When the gesture is cancelled (browser took it over, system popup, …) drop the stroke in progress.
  // Committing it here would produce exactly the "single dot and done" symptom.
  const cancelStroke = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      panRef.current = null
      return
    }
    drawingRef.current = false
    erasingRef.current = false
    // Strokes erased before the cancel are already gone from the list — save that.
    if (erasedRef.current) markDirty()
    erasedRef.current = false
    if (rafRef.current !== undefined) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = undefined
    }
    draftRef.current = []
    setDraft(null)
    applyNewer()
  }

  // ---- Undo / clear all ---------------------------------------------------
  const undo = useCallback(() => {
    const action = historyRef.current.pop()
    if (!action) return
    let next: InkStroke[]
    if (action.type === 'add') {
      next = strokesRef.current.filter((s) => s.id !== action.stroke.id)
    } else {
      next = [...strokesRef.current]
      // a stroke that came back from another device meanwhile is not added twice (docs/adr/2813-*)
      const here = new Set(next.map((s) => s.id))
      // To undo the erase order, re-insert starting from the smallest index.
      for (const { index, stroke } of [...action.strokes].sort((x, y) => x.index - y.index)) {
        if (!here.has(stroke.id)) next.splice(Math.min(index, next.length), 0, stroke)
      }
    }
    strokesRef.current = next
    setStrokes(next)
    markDirty()
  }, [markDirty])

  const clearAll = useCallback(() => {
    if (strokesRef.current.length === 0) return
    historyRef.current.push({
      type: 'erase',
      strokes: strokesRef.current.map((stroke, index) => ({ index, stroke })),
    })
    strokesRef.current = []
    setStrokes([])
    markDirty()
  }, [markDirty])

  // ⌘Z / Ctrl+Z (registry `ink.undo`, run by the app dispatcher) — body editing is locked, so it does
  // not conflict with the editor. Keys typed into a field (title, comment box, search) belong to that
  // field: the command is `inInputs: 'deny'`.
  useCommand('ink.undo', () => {
    undo()
  })
  // Esc leaves pen mode — a local dismiss key like a dialog's, not a registry command.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && targetKind(e.target) === 'none') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const draftStroke =
    draft && draft.length >= 3
      ? {
          path: strokePath(
            draft,
            settings.tool === 'highlighter' ? settings.size * 5 : settings.size,
          ),
          highlighter: settings.tool === 'highlighter',
        }
      : null

  // One stroke. Black ink carries a class that index.css gives a light colour on a dark screen; the stored
  // colour stays in `fill`, for the light theme and for print. Where the stroke crosses a picture, a second
  // copy in the stored colour is drawn over it, shown on a dark screen only.
  const drawn = (key: string, d: string, color: string, highlighter: boolean, onPicture: () => boolean) => {
    const look = { d, fill: color, opacity: highlighter ? 0.32 : 1, style: { pointerEvents: 'none' as const } }
    if (!isDarkInk(color)) return <path key={key} {...look} />
    return [
      <path key={key} {...look} className="nd-ink-black" />,
      pictures.length > 0 && onPicture() && <path key={`${key}:p`} {...look} className="nd-ink-on-picture" clipPath={`url(#${clipId})`} />,
    ]
  }

  const layer = (
    <svg
      aria-label={t('ink.layer')}
      width={box.width}
      height={box.height}
      viewBox={`0 0 ${INK_CANVAS_WIDTH} ${Math.max(1, viewHeight)}`}
      preserveAspectRatio="none"
      className="absolute z-30"
      style={{
        left: box.left,
        top: box.top,
        // Turn off all browser gestures — with pan-y, S Pen drags get taken as scrolls.
        // Finger scrolling is handled by panStart/panMove/panEnd above instead.
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
        cursor: blocked ? 'not-allowed' : settings.tool === 'eraser' ? 'cell' : 'crosshair',
      }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endStroke}
      onPointerCancel={cancelStroke}
      onPointerLeave={endStroke}
    >
      {/* pointerEvents:none — touch-action is not inherited, so putting the pen on a stroke made
          that <path> (touch-action:auto) the hit target and the browser took the gesture.
          Hit testing is done by coordinates anyway (strokeHit), so DOM hits are not needed. */}
      {pictures.length > 0 && (
        <clipPath id={clipId}>
          {pictures.map((r, i) => (
            <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} />
          ))}
        </clipPath>
      )}
      {strokes.map((s) =>
        drawn(s.id, storedPath(s), s.color, s.tool === 'highlighter', () => {
          const b = strokeBox(s)
          return pictures.some((r) => touches(r, b))
        }),
      )}
      {draftStroke && drawn('draft', draftStroke.path, settings.color, draftStroke.highlighter, () => true)}
    </svg>
  )

  return (
    <>
      {/* Absolutely positioned in the scroll container's content coordinates — scrolls with
          the body (same approach as comment badges). */}
      {portalHost && createPortal(layer, portalHost)}

      <InkToolbar
        settings={settings}
        onChange={setSettings}
        onUndo={undo}
        onClear={clearAll}
        onClose={onClose}
        saving={saveInk.isPending}
        strokeCount={strokes.length}
        notice={
          blocked ? (
            <>
              <span>
                {t('ink.loadFailed')}
                {strokes.length > 0 && ` ${t('ink.loadFailedPending')}`}
              </span>
              <button
                type="button"
                onClick={() => void retryLoad()}
                className="shrink-0 rounded-md border border-line px-3 py-1.5 text-sm text-ink transition-colors duration-150 hover:bg-hover pointer-coarse:min-h-11"
              >
                {t('common.retry')}
              </button>
            </>
          ) : undefined
        }
      />
    </>
  )
}
