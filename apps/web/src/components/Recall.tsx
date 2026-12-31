import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'
import { renderMathIn } from '../lib/katex'
import { isTopLayer, pushLayer } from '../lib/layers'
import { renderMermaidIn } from '../lib/mermaidPublic'
import { prefersReducedMotion } from '../lib/motion'
import { cellKeys, closedToggles, copiedText, copyColumn, copyLive, coverAnswers, distanceTo, guardUnder, isWaiting, LIVE_BOX, liveBlocks, padCells, recallKey, replaceLive } from '../lib/recall'
import { holdCommands, shortcutById } from '../lib/shortcuts'
import { useTheme } from '../lib/theme'
import type { InklingEditor } from './CollabEditor'
import './recall.css'

// "Cover and recall" (docs/adr/3050-*..3053-*): the page as it is being read, with its bold and highlighted
// words covered. A press shows one, another press covers it again. It stands in the page's own pane and shows a
// copy of the page's column; the live editor stays mounted under it, out of sight and untouched, so nothing done
// here can reach the document and leaving gives back the page where it was. Nothing is stored.

export function RecallIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h16M4 18h9" />
      <rect x="4" y="9.5" width="7" height="5" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M14 12h6" />
    </svg>
  )
}

/** The pane of the open page and the part of it that scrolls, from the page's editor. */
function placeOf(editor: InklingEditor) {
  const scroller = editor.domElement?.closest<HTMLElement>('.nd-under-bar')
  const column = scroller?.querySelector<HTMLElement>('.nd-doc-head')?.parentElement
  const pane = scroller?.parentElement?.parentElement?.parentElement
  return scroller && column && pane ? { scroller, column, pane } : null
}

/** The block at the top of what is on screen, and how far it is from the top. */
function topBlock(scroller: HTMLElement, attr: string): { id: string; offset: number } | null {
  const top = scroller.getBoundingClientRect().top
  for (const block of scroller.querySelectorAll<HTMLElement>(`.bn-block-outer[${attr}]`)) {
    const r = (block.querySelector('.bn-block-content') ?? block).getBoundingClientRect()
    if (r.height > 0 && r.bottom > top) return { id: block.getAttribute(attr) ?? '', offset: r.top - top }
  }
  return null
}

const COPY_ID = 'data-recall-block'
/** A live block is copied again this long after it changed. */
const REDRAW_MS = 150
/** How long the page under this stays at a block that loads before the next one has its turn. */
const LOAD_MS = 400
/** How far beside a cell a finger may land. */
const FINGER = 14

/** Commands of the page and its text; what belongs to the app goes on. */
const HELD = new Set(['page', 'editor', 'ink', 'table'])

/** What a live block is called while it has nothing to show. */
function nameOf(content: Element): 'chart.slashTitle' | 'recall.block' {
  return content.getAttribute('data-content-type') === 'chart' ? 'chart.slashTitle' : 'recall.block'
}

export function Recall({ editor, title, onClose, onEmpty }: { editor: InklingEditor; title: string; onClose: () => void; onEmpty: () => void }) {
  const t = useT()
  const { resolved } = useTheme()
  const [place] = useState(() => placeOf(editor))
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const cells = useRef<HTMLElement[]>([])
  const current = useRef(-1)
  const [count, setCount] = useState({ shown: 0, total: 0 })
  /** the last answer shown, for a screen reader */
  const [said, setSaid] = useState('')
  const [changed, setChanged] = useState(false)
  // built again on request, when the page was edited meanwhile
  const [round, setRound] = useState(0)
  const latest = useRef({ t, onClose, onEmpty, editor })
  latest.current = { t, onClose, onEmpty, editor }

  // The browser's Back (a phone's back gesture) ends it: one entry of its own on top of the page's.
  const left = useRef(false)
  useLayoutEffect(() => {
    window.history.pushState({ ...window.history.state, inklingRecall: true }, '')
    const onPop = () => {
      left.current = true
      latest.current.onClose()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const end = useCallback((nothing = false) => {
    if (left.current) return
    left.current = true
    if (nothing) latest.current.onEmpty()
    else latest.current.onClose()
    if ((window.history.state as { inklingRecall?: boolean } | null)?.inklingRecall) window.history.back()
  }, [])

  const cover = useCallback((i: number, on: boolean) => {
    const cell = cells.current[i]
    if (on) cell.setAttribute('data-covered', '')
    else cell.removeAttribute('data-covered')
    // covered: a name that says nothing; shown: its own text is its name
    if (on) cell.setAttribute('aria-label', latest.current.t('recall.cell', { n: i + 1, total: cells.current.length }))
    else cell.removeAttribute('aria-label')
    cell.setAttribute('aria-pressed', String(!on))
  }, [])
  const recount = useCallback(() => {
    const total = cells.current.length
    setCount({ total, shown: cells.current.filter((c) => !c.hasAttribute('data-covered')).length })
  }, [])

  useLayoutEffect(() => {
    if (!place) return
    // the menu that started this gives its focus back first
    const id = requestAnimationFrame(() => scrollRef.current?.focus({ preventScroll: true }))
    const at = topBlock(place.scroller, 'data-id')
    const top = place.scroller.scrollTop
    return () => {
      cancelAnimationFrame(id)
      place.pane.removeAttribute('data-recall-open')
      document.documentElement.removeAttribute('data-recalling')
      // the page under it may have been scrolled to load its live blocks (below)
      if (place.scroller.scrollTop === top) return
      place.scroller.scrollTop = top
      const block = at && place.scroller.querySelector(`.bn-block-outer[data-id="${CSS.escape(at.id)}"]`)
      const r = (block?.querySelector('.bn-block-content') ?? block)?.getBoundingClientRect()
      if (at && r?.height) place.scroller.scrollTop += r.top - place.scroller.getBoundingClientRect().top - at.offset
    }
  }, [place])

  useLayoutEffect(() => {
    const scroll = scrollRef.current
    const now = placeOf(latest.current.editor)
    if (!scroll || !now) return end()
    const again = scroll.childElementCount > 0
    const at = again ? topBlock(scroll, COPY_ID) : topBlock(now.scroller, 'data-id')
    // the page under it: out of sight while this is open. After the page was measured and before the copy is, so
    // that the browser works out the styles of both once.
    now.pane.setAttribute('data-recall-open', '')
    document.documentElement.setAttribute('data-recalling', '')
    const before = again ? cellKeys(cells.current).filter((_, i) => !cells.current[i].hasAttribute('data-covered')) : []

    const copy = copyColumn(now.column)
    const body = copy.querySelector('.bn-editor')
    cells.current = body ? coverAnswers(body) : []
    current.current = -1
    if (cells.current.length === 0) return end(true)
    const shown = new Set(before)
    const keys = shown.size ? cellKeys(cells.current) : []
    cells.current.forEach((cell, i) => {
      cell.setAttribute('role', 'button')
      cell.setAttribute('tabindex', i === 0 ? '0' : '-1')
      cover(i, !shown.has(keys[i]))
    })
    for (const wrapper of copy.querySelectorAll('.bn-toggle-wrapper')) labelToggle(wrapper, latest.current.t('recall.toggle'))
    // formulas the editor had not drawn yet (it draws them near the screen on pages with very many)
    for (const el of copy.querySelectorAll<HTMLElement>('.nd-math-pending')) {
      el.setAttribute('data-latex', el.textContent ?? '')
      if (el.tagName === 'DIV') el.setAttribute('data-content-type', 'math')
      else el.setAttribute('data-inline-content-type', 'inlineMath')
    }
    // what is still loading is named, not shown as an empty place
    const live = now.scroller.querySelector('.bn-editor')
    const from = live ? liveBlocks(live, 'data-id') : new Map<string, HTMLElement>()
    if (body) for (const [id, to] of liveBlocks(body, COPY_ID)) if (from.has(id)) replaceLive(to, copyLive(from.get(id)!, latest.current.t(nameOf(to))))
    scroll.replaceChildren(copy)
    padCells(cells.current)
    const undoMath = renderMathIn(scroll)
    scroll.scrollTop = 0
    if (at) {
      const block = scroll.querySelector(`[${COPY_ID}="${CSS.escape(at.id)}"]`)
      const r = (block?.querySelector('.bn-block-content') ?? block)?.getBoundingClientRect()
      if (r) scroll.scrollTop = r.top - scroll.getBoundingClientRect().top - at.offset
    }
    recount()
    setSaid('')
    setChanged(false)
    return undoMath
  }, [round, cover, recount, end])

  // diagrams that were not drawn yet, and the editor's own colours, follow the theme
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    for (const el of scroll.querySelectorAll('[data-color-scheme]')) el.setAttribute('data-color-scheme', resolved)
    return renderMermaidIn(scroll, resolved)
  }, [resolved, round])

  // Charts, database views, pages and query results come late and change by themselves. The live ones go on under this
  // and are copied again when they change; they load when they come on screen, so the page under this is scrolled to one
  // when its copy comes near (docs/adr/3054-*).
  useEffect(() => {
    const scroll = scrollRef.current
    const now = placeOf(latest.current.editor)
    const live = now?.scroller.querySelector('.bn-editor')
    const copied = scroll?.querySelector('.bn-editor')
    if (!scroll || !now || !live || !copied) return
    const copies = liveBlocks(copied, COPY_ID)
    if (copies.size === 0) return
    // looked up each time: the editor makes a block's element anew when it likes
    const source = (id: string) => live.querySelector<HTMLElement>(`.bn-block-outer[data-id="${CSS.escape(id)}"] .bn-block-content`)
    const idOf = (el: Element | null) => el?.closest(`[${COPY_ID}]`)?.getAttribute(COPY_ID) ?? ''
    const timers = new Map<string, number>()
    const draw = (id: string) => {
      timers.delete(id)
      const [src, to] = [source(id), copies.get(id)]
      if (src && to) replaceLive(to, copyLive(src, latest.current.t(nameOf(src))))
    }
    const changes = new MutationObserver((list) => {
      for (const m of list) {
        for (let at = m.target.parentElement?.closest('.bn-block-outer'); at; at = at.parentElement?.closest('.bn-block-outer')) {
          const id = at.getAttribute('data-id') ?? ''
          if (copies.has(id) && !timers.has(id)) timers.set(id, window.setTimeout(() => draw(id), REDRAW_MS))
        }
      }
    })
    changes.observe(live, { subtree: true, childList: true, characterData: true, attributes: true })
    // one after the other: two that wait can be further apart than the screen is high
    const wanted = new Set<string>()
    let turn: number | undefined
    const load = () => {
      window.clearTimeout(turn)
      turn = undefined
      for (const id of wanted) {
        const src = source(id)
        wanted.delete(id)
        if (!src || !isWaiting(src)) continue
        wanted.add(id) // to the end of the line
        const r = src.getBoundingClientRect()
        if (r.height) now.scroller.scrollTop += r.top - now.scroller.getBoundingClientRect().top - 80
        turn = window.setTimeout(load, LOAD_MS)
        return
      }
    }
    const near = new IntersectionObserver(
      (list) => {
        for (const e of list) {
          const id = idOf(e.target)
          if (e.isIntersecting) wanted.add(id)
          else wanted.delete(id)
        }
        if (turn === undefined) load()
      },
      { root: scroll, rootMargin: '200px' },
    )
    for (const [id, to] of copies) {
      draw(id)
      const [a, b] = [source(id)?.querySelector(LIVE_BOX), to.querySelector(LIVE_BOX)]
      if (a && b) [b.scrollTop, b.scrollLeft] = [a.scrollTop, a.scrollLeft]
      near.observe(to)
    }
    // a long table draws the rows on screen: the one under this follows its copy
    const onScroll = (e: Event) => {
      const box = e.target as Element
      if (!box.matches?.(LIVE_BOX)) return
      const src = source(idOf(box))?.querySelector(LIVE_BOX)
      if (src) src.scrollTop = box.scrollTop
    }
    scroll.addEventListener('scroll', onScroll, true)
    return () => {
      changes.disconnect()
      near.disconnect()
      scroll.removeEventListener('scroll', onScroll, true)
      timers.forEach((id) => window.clearTimeout(id))
      window.clearTimeout(turn)
    }
  }, [round])

  // Nothing typed here may reach the page under it, whatever has or had the focus (docs/adr/3054-*).
  useEffect(() => {
    if (!place) return
    const release = holdCommands((id) => HELD.has(shortcutById(id)?.scope ?? ''))
    const unguard = guardUnder(place.pane, () => rootRef.current)
    return () => {
      unguard()
      release()
    }
  }, [place])

  // Somebody edits the page meanwhile: the copy stays as it is, and says so.
  useEffect(() => editor.onChange(() => setChanged(true)), [editor])

  const setCurrent = (i: number) => {
    cells.current[current.current >= 0 ? current.current : 0]?.setAttribute('tabindex', '-1')
    cells.current[i]?.setAttribute('tabindex', '0')
    current.current = i
  }
  const toggle = (i: number) => {
    const cell = cells.current[i]
    if (!cell) return
    const on = !cell.hasAttribute('data-covered')
    cover(i, on)
    setCurrent(i)
    recount()
    setSaid(on ? '' : copiedText(cell))
  }
  const all = (on: boolean) => {
    cells.current.forEach((_, i) => cover(i, on))
    recount()
    setSaid('')
  }
  const unfold = (wrapper: Element, open: boolean) => {
    wrapper.setAttribute('data-show-children', String(open))
    wrapper.querySelector(':scope > .bn-toggle-button')?.setAttribute('aria-expanded', String(open))
  }

  /** The cell the keys start from: the one last used while it is on screen, else the first one on screen. */
  const start = (): { i: number; used: boolean } => {
    const view = scrollRef.current!.getBoundingClientRect()
    const seen = (c: HTMLElement) => {
      const r = c.getBoundingClientRect()
      return r.height > 0 && r.bottom > view.top && r.top < view.bottom
    }
    const i = current.current
    if (i >= 0 && seen(cells.current[i])) return { i, used: true }
    const first = cells.current.findIndex((c) => {
      const r = c.getBoundingClientRect()
      return r.height > 0 && r.bottom > view.top
    })
    return { i: first < 0 ? cells.current.length - 1 : first, used: false }
  }
  const goTo = (i: number) => {
    const cell = cells.current[i]
    const scroll = scrollRef.current
    if (!cell || !scroll) return
    for (const wrapper of closedToggles(cell)) unfold(wrapper, true)
    setCurrent(i)
    cell.focus({ preventScroll: true })
    const view = scroll.getBoundingClientRect()
    const r = cell.getBoundingClientRect()
    if (r.top < view.top + view.height * 0.1 || r.bottom > view.bottom - view.height * 0.15)
      scroll.scrollBy({ top: r.top - view.top - view.height * 0.4, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const at = document.activeElement
    // the sidebar, a dialog over the page: their keys are theirs
    if (at && at !== document.body && !rootRef.current?.contains(at)) return
    const key = recallKey(e.key)
    if (!key) return
    if (key === 'toggle' && at?.closest('button')) return
    e.preventDefault()
    e.stopPropagation()
    if (key === 'end') return end()
    const { i, used } = start()
    if (key === 'toggle') {
      goTo(i)
      toggle(i)
    } else if (key === 'next') goTo(used ? Math.min(i + 1, cells.current.length - 1) : i)
    else goTo(Math.max(0, i - 1))
  }
  useEffect(() => {
    const layer = { close: () => end() }
    const remove = pushLayer(layer)
    // capture: the app's own shortcuts do not see the keys used here
    const onKey = (e: KeyboardEvent) => {
      if (isTopLayer(layer)) keys.current(e)
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      remove()
      window.removeEventListener('keydown', onKey, true)
    }
  }, [end])

  const finger = useRef(false)
  const onClick = (e: React.MouseEvent) => {
    const target = e.target as Element
    const wrapper = target.closest('.bn-toggle-button')?.parentElement
    if (wrapper) return unfold(wrapper, wrapper.getAttribute('data-show-children') !== 'true')
    let cell = target.closest<HTMLElement>('.nd-recall-cell')
    if (!cell && finger.current) {
      // a finger is wider than a line of text: the nearest cell it touches
      let best = FINGER
      for (const c of target.closest('.bn-block-outer, .nd-recall-scroll')?.querySelectorAll<HTMLElement>('.nd-recall-cell') ?? []) {
        const d = distanceTo(c.getClientRects(), e.clientX, e.clientY)
        if (d < best) [best, cell] = [d, c]
      }
    }
    // the end of selecting text over a cell is not a press
    if (!cell || !window.getSelection()?.isCollapsed) return
    toggle(cells.current.indexOf(cell))
  }
  const onCopy = (e: React.ClipboardEvent) => {
    const picked = window.getSelection()
    if (!picked?.rangeCount || picked.isCollapsed) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', copiedText(picked.getRangeAt(0).cloneContents()))
  }

  if (!place) return null
  return createPortal(
    <div
      ref={rootRef}
      role="region"
      aria-label={t('recall.label', { title: title || t('common.untitled') })}
      data-testid="recall"
      className="nd-recall"
      onPointerDown={(e) => {
        // the app's drag sensors live above; presses here stay here
        e.stopPropagation()
        finger.current = e.pointerType === 'touch'
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      <div className="nd-recall-bar">
        <button type="button" className="nd-recall-btn" onClick={() => end()} data-testid="recall-end">
          {t('recall.end')}
        </button>
        <span className="nd-recall-count" data-testid="recall-count" aria-label={t('recall.countLabel', count)} role="status">
          {t('recall.count', count)}
        </span>
        <span className="nd-recall-pair">
          <button type="button" className="nd-recall-btn" onClick={() => all(true)} data-testid="recall-cover-all">
            {t('recall.coverAll')}
          </button>
          <button type="button" className="nd-recall-btn" onClick={() => all(false)} data-testid="recall-show-all">
            {t('recall.showAll')}
          </button>
        </span>
      </div>
      <div ref={scrollRef} className="nd-recall-scroll" tabIndex={-1} onClick={onClick} onCopy={onCopy} />
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
      {changed && (
        <div className="nd-recall-note" role="status">
          <span>{t('recall.changed')}</span>
          <button type="button" className="nd-recall-btn" onClick={() => setRound((n) => n + 1)} data-testid="recall-again">
            {t('recall.again')}
          </button>
        </div>
      )}
    </div>,
    place.pane,
  )
}

/** The arrow of a toggle in the copy: closed or open as in the page, and pressable. */
function labelToggle(wrapper: Element, label: string) {
  const button = wrapper.querySelector(':scope > .bn-toggle-button')
  button?.setAttribute('aria-label', label)
  button?.setAttribute('aria-expanded', String(wrapper.getAttribute('data-show-children') === 'true'))
  button?.setAttribute('tabindex', '0')
}
