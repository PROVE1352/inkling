import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PublicChartDTO } from '@inkling/shared'
import { createPortal } from 'react-dom'
import { prefersReducedMotion } from '../lib/motion'
import { useTheme } from '../lib/theme'
import { slideKey, splitSlides, swipeDirection } from '../lib/present'
import { renderMathIn } from '../lib/katex'
import { renderPublicChartsIn } from '../lib/publicCharts'
import { renderMermaidIn } from '../lib/mermaidPublic'
import { useT } from '../i18n'
import { ArrowLeftIcon, ArrowRightIcon } from './Icons'

// Presentation mode (docs/adr/1843-*): a page's blocks as full-screen slides, split at its
// highest-level headings and at dividers. Read-only: slides show copies of the blocks (the live
// editor's DOM, or a public link's server HTML), never the editor itself, so nothing typed or
// clicked here can reach the document. ←/→ (also PageUp/PageDown, Space, Home/End), swipe, Esc.
// The slide change animates only without prefers-reduced-motion.

/** "Present" glyph (a screen on a stand). Own icon so Icons.tsx stays untouched. */
export function PresentIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M12 16v4M8 20h8M10 8.5v4l3.5-2z" />
    </svg>
  )
}

export function Presentation({
  title,
  icon,
  blocks,
  renderMath = false,
  charts,
  onClose,
}: {
  title: string
  icon?: ReactNode
  /** Top-level blocks to present: detached copies (they are cloned again per slide view). */
  blocks: Element[]
  /** Server HTML carries equations as LaTeX source (public links); the editor's copies are rendered already. */
  renderMath?: boolean
  /** A public page's charts, drawn on the slides that hold their tables (docs/adr/2440-*). */
  charts?: PublicChartDTO[]
  onClose: () => void
}) {
  const t = useT()
  const slides = useMemo(() => splitSlides(blocks), [blocks])
  const [index, setIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // a slide taller than the screen scrolls inside (docs/adr/2323-*): wheel, touch, and ↑ ↓ here
  const slideRef = useRef<HTMLDivElement>(null)
  const reduced = useMemo(() => prefersReducedMotion(), [])
  // BlockNote's themed variables key off data-color-scheme on .bn-container
  const { resolved } = useTheme()
  const count = slides.length
  // the latest onClose without re-running the full-screen effect when the parent re-renders
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const go = useCallback((i: number) => setIndex(Math.max(0, Math.min(count - 1, i))), [count])

  // Fill the slide with fresh copies (the same block may be shown again after going back). Mermaid
  // code blocks are drawn here as on public pages (docs/adr/2191-*): a public link's HTML carries
  // only the source, and an editor copy whose diagram had not been drawn yet would show its code.
  // A copy that already holds the editor's drawn diagram is left as it is.
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.replaceChildren(...(slides[index] ?? []).map((b) => b.cloneNode(true)))
    el.scrollTop = 0
    const undoMath = renderMath ? renderMathIn(el) : undefined
    const undoMermaid = renderMermaidIn(el, resolved)
    const undoCharts = renderPublicChartsIn(el, charts, resolved)
    return () => {
      undoMath?.()
      undoMermaid()
      undoCharts()
    }
  }, [slides, index, renderMath, resolved, charts])

  // Full screen where the browser allows it (iOS Safari: the fixed overlay is the fallback). Leaving
  // full screen from the browser (its own Esc) ends the presentation too.
  useEffect(() => {
    const el = rootRef.current
    let entered = false
    const onChange = () => {
      if (document.fullscreenElement) entered = true
      else if (entered) closeRef.current()
    }
    document.addEventListener('fullscreenchange', onChange)
    if (el?.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen().catch(() => {
        // not allowed (no user gesture in this frame, iframe policy): the overlay still covers the page
      })
    }
    el?.focus()
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {})
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'Escape') {
        e.preventDefault()
        closeRef.current()
        return
      }
      // Space/Enter on the presenter's own buttons press them
      if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement | null)?.closest?.('button')) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const el = slideRef.current
        if (el && el.scrollHeight > el.clientHeight) {
          e.preventDefault()
          e.stopPropagation()
          el.scrollBy({ top: (e.key === 'ArrowDown' ? 1 : -1) * Math.round(el.clientHeight * 0.2) })
        }
        return
      }
      const next = slideKey(e.key, index, count)
      if (next === null) return
      e.preventDefault()
      e.stopPropagation()
      go(next)
    }
    // capture: app shortcuts and the editor underneath never see the presenter's keys
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [index, count, go])

  // Swipe (touch and pen; a mouse drag selects text as usual)
  const start = useRef<{ x: number; y: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    start.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY }
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const s = start.current
    start.current = null
    if (!s) return
    const dir = swipeDirection(e.clientX - s.x, e.clientY - s.y)
    if (dir) go(index + dir)
  }

  const btn =
    'rounded-md px-3 py-2 text-sm text-sub transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent'

  return createPortal(
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={t('present.label', { title: title || t('common.untitled') })}
      aria-roledescription={t('present.roleDescription')}
      tabIndex={-1}
      data-testid="presentation"
      onPointerDown={(e) => {
        // the app's drag sensors live on the document; keep the presenter's gestures here
        e.stopPropagation()
        onPointerDown(e)
      }}
      onPointerUp={onPointerUp}
      className="fixed inset-0 z-[100] flex flex-col bg-app text-ink outline-none"
      style={{ touchAction: 'pan-y' }}
    >
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden px-6 py-8 sm:px-16">
        <div
          key={`slide:${index}`}
          ref={slideRef}
          data-testid="presentation-slide"
          className={`flex max-h-full w-full max-w-5xl flex-col overflow-y-auto ${reduced ? '' : 'nd-fade'}`}
          aria-live="polite"
        >
          {index === 0 && (
            <div className={slides[0]?.length ? 'mb-8' : 'flex min-h-[50vh] flex-col justify-center'}>
              {icon && <div className="mb-3 text-6xl leading-none">{icon}</div>}
              <h1 className="text-4xl font-bold leading-tight sm:text-6xl">{title || t('common.untitled')}</h1>
            </div>
          )}
          <div
            ref={bodyRef}
            data-color-scheme={resolved}
            className="bn-container bn-default-styles nd-public-body nd-present-body text-[clamp(1.1rem,2.2vw,1.75rem)] leading-relaxed [&_h1]:text-[2em] [&_h2]:text-[1.6em] [&_h3]:text-[1.3em] [&_img]:mx-auto [&_img]:max-h-[60vh]"
          />
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-3 py-2 text-sm">
        <button type="button" onClick={onClose} className={btn} data-testid="presentation-close">
          {t('present.exit')}
        </button>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => go(index - 1)} disabled={index === 0} aria-label={t('present.previous')} className={btn}>
            <ArrowLeftIcon size={16} />
          </button>
          <span className="min-w-16 text-center tabular-nums text-sub" aria-live="polite">
            {t('present.position', { current: index + 1, total: count })}
          </span>
          <button type="button" onClick={() => go(index + 1)} disabled={index >= count - 1} aria-label={t('present.next')} className={btn}>
            <ArrowRightIcon size={16} />
          </button>
        </div>
        <span className="hidden text-xs text-sub sm:block">{t('present.keysHint')}</span>
      </div>
    </div>,
    document.body,
  )
}
