import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { usePages } from '../api'
import { t, useT, type TKey } from '../i18n'
import { kindLabel } from '../lib/pageIcon'
import { mdToLines, previewPlace, type PreviewLine } from '../lib/previewLines'
import { PageIconGlyph } from './PageIconGlyph'

// Internal link preview (like Obsidian's "Page preview") — hovering a wikilink in the body (<a href="/w/…/p/…">)
// or a page mention chip for ~500ms shows the title and the page's text as plain lines; the card scrolls.
// Events are delegated to the container (mouseover/mouseout), so there are only 2 listeners regardless of link count.
// The body is fetched via the existing single-page md export (GET /api/pages/:id/export?format=md) and kept in a module cache
// (that endpoint is limited to 20 requests/minute, so caching is required — hovering the same link again sends no request).

const HOVER_MS = 500
const HIDE_MS = 200
const CACHE_TTL = 60_000
const WIDTH = 380
const MAX_HEIGHT = 420

/** `error` holds a dictionary key, translated at render time. */
type Entry = { lines: PreviewLine[] | null; more?: boolean; error?: TKey; at: number }

const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<Entry>>()

function loadPreview(pageId: string): Promise<Entry> {
  const hit = cache.get(pageId)
  if (hit && Date.now() - hit.at < CACHE_TTL) return Promise.resolve(hit)
  const pending = inflight.get(pageId)
  if (pending) return pending
  const p = fetch(`/api/pages/${pageId}/export?format=md`, { credentials: 'same-origin' })
    .then(async (res): Promise<Entry> => {
      if (res.status === 429) return { lines: null, error: 'linkPreview.rateLimited', at: Date.now() }
      if (!res.ok) return { lines: null, error: 'linkPreview.unavailable', at: Date.now() }
      return { ...mdToLines(await res.text(), t('linkPreview.image')), at: Date.now() }
    })
    .catch(() => ({ lines: null, error: 'linkPreview.unavailable', at: Date.now() }) as Entry)
    .then((entry) => {
      inflight.delete(pageId)
      // Transient errors (429) are not cached, so the next hover retries
      if (entry.lines) {
        cache.set(pageId, entry)
        // Cache cap — evict oldest first (prevents memory buildup)
        if (cache.size > 50) cache.delete(cache.keys().next().value as string)
      }
      return entry
    })
  inflight.set(pageId, p)
  return p
}

// Hover target → page id (wikilink href or mention chip data-page-id)
function targetPageId(el: EventTarget | null): { id: string; anchor: HTMLElement } | null {
  if (!(el instanceof Element)) return null
  const mention = el.closest<HTMLElement>('[data-page-id]')
  // a database block carries its database's id, and shows that database already
  if (mention?.querySelector('[data-dbview-block]')) return null
  if (mention?.dataset.pageId) return { id: mention.dataset.pageId, anchor: mention }
  const a = el.closest<HTMLAnchorElement>('a[href]')
  if (!a) return null
  const m = (a.getAttribute('href') ?? '').match(/^\/w\/[^/]+\/p\/([^/?#]+)/)
  return m ? { id: m[1], anchor: a } : null
}

function PreviewRow({ line: l }: { line: PreviewLine }) {
  if (l.table) {
    const cell = 'border-b border-line py-1 pr-3 text-left align-top break-keep [overflow-wrap:anywhere] last:pr-0'
    return (
      <table className="my-1 w-full border-collapse text-xs leading-normal">
        {l.table.head && (
          <thead>
            <tr>
              {l.table.head.map((c, i) => (
                <th key={i} scope="col" className={`${cell} font-semibold text-ink`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {l.table.rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j} className={cell}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    )
  }
  const look = l.heading
    ? 'mt-1 font-semibold text-ink first:mt-0'
    : l.code
      ? 'whitespace-pre-wrap font-mono text-xs'
      : l.callout
        ? 'my-1 whitespace-pre-line rounded-md bg-hover px-2.5 py-1.5 text-ink'
        : ''
  return (
    <p style={l.indent ? { paddingLeft: l.indent * 12 } : undefined} className={`[overflow-wrap:anywhere] ${look}`}>
      {l.text}
    </p>
  )
}

type Open = { id: string; rect: DOMRect }

export function LinkPreview({
  wsId,
  containerRef,
}: {
  wsId: string
  containerRef: RefObject<HTMLElement | null>
}) {
  const tr = useT()
  const navigate = useNavigate()
  const pages = usePages(wsId)
  const [open, setOpen] = useState<Open | null>(null)
  const [entry, setEntry] = useState<Entry | null>(null)
  const showTimer = useRef<number | undefined>(undefined)
  const hideTimer = useRef<number | undefined>(undefined)
  const popRef = useRef<HTMLDivElement>(null)
  const hoverRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const onOver = (e: MouseEvent) => {
      const t = targetPageId(e.target)
      if (!t) return
      window.clearTimeout(hideTimer.current)
      if (hoverRef.current === t.anchor) return
      hoverRef.current = t.anchor
      window.clearTimeout(showTimer.current)
      showTimer.current = window.setTimeout(() => {
        if (!t.anchor.isConnected) return
        setOpen({ id: t.id, rect: t.anchor.getBoundingClientRect() })
      }, HOVER_MS)
    }
    const onOut = (e: MouseEvent) => {
      if (!hoverRef.current) return
      const to = e.relatedTarget as Node | null
      if (to && (hoverRef.current.contains(to) || popRef.current?.contains(to))) return
      hoverRef.current = null
      window.clearTimeout(showTimer.current)
      window.clearTimeout(hideTimer.current)
      hideTimer.current = window.setTimeout(() => setOpen(null), HIDE_MS)
    }
    // Close immediately once clicking, scrolling or typing starts
    const close = () => {
      hoverRef.current = null
      window.clearTimeout(showTimer.current)
      setOpen(null)
    }
    root.addEventListener('mouseover', onOver)
    root.addEventListener('mouseout', onOut)
    root.addEventListener('mousedown', close)
    root.addEventListener('scroll', close, { passive: true })
    root.addEventListener('keydown', close)
    return () => {
      root.removeEventListener('mouseover', onOver)
      root.removeEventListener('mouseout', onOut)
      root.removeEventListener('mousedown', close)
      root.removeEventListener('scroll', close)
      root.removeEventListener('keydown', close)
      window.clearTimeout(showTimer.current)
      window.clearTimeout(hideTimer.current)
    }
  }, [containerRef])

  const page = open ? pages.data?.find((p) => p.id === open.id) : undefined
  const isDoc = page?.kind === 'doc'

  useEffect(() => {
    if (!open || !isDoc) {
      setEntry(null)
      return
    }
    let alive = true
    const cached = cache.get(open.id)
    setEntry(cached ?? null)
    void loadPreview(open.id).then((e) => {
      if (alive) setEntry(e)
    })
    return () => {
      alive = false
    }
  }, [open, isDoc])

  if (!open) return null

  // Below the link, or above it when there is more room; never taller than the room. Clamped horizontally.
  const width = Math.min(WIDTH, window.innerWidth - 16)
  const left = Math.max(8, Math.min(open.rect.left, window.innerWidth - width - 8))
  const { below, maxHeight } = previewPlace(open.rect, window.innerHeight, MAX_HEIGHT)
  const style = below
    ? { left, top: open.rect.bottom + 6, width, maxHeight }
    : { left, bottom: window.innerHeight - open.rect.top + 6, width, maxHeight }
  const openPage = () => {
    setOpen(null)
    navigate(`/w/${wsId}/p/${open.id}`)
  }

  return createPortal(
    <div
      ref={popRef}
      role="tooltip"
      data-link-preview
      style={style}
      onMouseEnter={() => window.clearTimeout(hideTimer.current)}
      onMouseLeave={() => {
        hoverRef.current = null
        hideTimer.current = window.setTimeout(() => setOpen(null), HIDE_MS)
      }}
      className="nd-pop fixed z-50 flex flex-col overflow-hidden rounded-lg border border-line bg-app py-3 shadow-xl"
    >
      <button
        type="button"
        onClick={openPage}
        className="mb-1.5 flex w-full shrink-0 px-3 items-center gap-1.5 text-left text-sm font-semibold text-ink hover:underline"
      >
        <span className="shrink-0 text-[15px] leading-none"><PageIconGlyph page={page ?? { icon: null, kind: 'doc' }} size={15} /></span>
        <span className="min-w-0 flex-1 truncate">
          {page ? page.title || tr('common.untitled') : tr('linkPreview.notFound')}
        </span>
      </button>
      {!page ? (
        <p className="px-3 text-xs text-sub">{tr('linkPreview.notFoundBody')}</p>
      ) : !isDoc ? (
        <p className="px-3 text-xs text-sub">{kindLabel(page.kind)}</p>
      ) : !entry ? (
        <p className="px-3 text-xs text-sub">{tr('common.loading')}</p>
      ) : entry.error ? (
        <p className="px-3 text-xs text-sub">{tr(entry.error)}</p>
      ) : entry.lines && entry.lines.length === 0 ? (
        <p className="px-3 text-xs text-sub">{tr('linkPreview.empty')}</p>
      ) : (
        // key: another page starts at its top
        <div key={open.id} className="nd-scroll flex min-h-0 flex-col gap-1 px-3 text-[13px] leading-relaxed text-sub">
          {entry.lines!.map((l, i) => (
            <PreviewRow key={i} line={l} />
          ))}
          {entry.more && (
            <button type="button" onClick={openPage} className="self-start py-1 font-medium text-ink underline underline-offset-2">
              {tr('linkPreview.more')}
            </button>
          )}
        </div>
      )}
    </div>,
    document.body,
  )
}
