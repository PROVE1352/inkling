import { useEffect, useRef, useState } from 'react'
import { usePages } from '../../api'
import { useT } from '../../i18n'
import { PageIconGlyph } from '../PageIconGlyph'
import { CANVAS_PRESETS } from './canvasColors'
import { FileTextIcon, LinkIcon, PaletteIcon, PlusIcon, TrashIcon, XIcon } from '../Icons'

// Canvas top toolbar: add text/page/link, pick a color, delete.
export function Toolbar({
  wsId,
  currentPageId,
  selectionCount,
  onAddText,
  onAddPage,
  onAddLink,
  onSetColor,
  onDelete,
}: {
  wsId: string
  currentPageId: string
  selectionCount: number
  onAddText: () => void
  onAddPage: (pageId: string) => void
  onAddLink: (url: string) => void
  onSetColor: (color: string | undefined) => void
  onDelete: () => void
}) {
  const t = useT()
  const pages = usePages(wsId)
  const [open, setOpen] = useState<null | 'page' | 'link' | 'color'>(null)
  const [query, setQuery] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(null)
    }
    const id = window.setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  const q = query.trim().toLowerCase()
  const matched = (pages.data ?? [])
    .filter((p) => p.id !== currentPageId && p.kind !== 'folder')
    .filter((p) => (q.length === 0 ? true : (p.title || '').toLowerCase().includes(q)))
    .slice(0, 8)

  const submitLink = () => {
    const url = linkUrl.trim()
    if (!url) return
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`
    onAddLink(normalized)
    setLinkUrl('')
    setOpen(null)
  }

  // on a phone: icons only (five words side by side used to break into columns of single letters)
  const btn =
    'flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm text-sub transition-colors duration-150 hover:bg-hover hover:text-ink max-sm:h-10 max-sm:w-11 max-sm:px-0'
  const word = 'max-sm:sr-only'
  const pop = 'nd-pop nd-menu absolute top-full mt-2 origin-top max-sm:-inset-x-8 max-sm:w-auto'

  return (
    <div
      ref={wrapRef}
      role="toolbar"
      aria-label={t('canvas.a11yToolbar')}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.stopPropagation()
        setOpen(null)
        wrapRef.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus()
      }}
      className="pointer-events-auto absolute left-1/2 top-3 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-line bg-app p-1 shadow-md"
    >
      <button type="button" onClick={onAddText} className={btn} title={t('canvas.addTextTitle')}>
        <PlusIcon size={16} /> <span className={word}>{t('canvas.text')}</span>
      </button>

      {/* Add page card (search popup) */}
      <div className="relative max-sm:static">
        <button
          type="button"
          onClick={() => setOpen((v) => (v === 'page' ? null : 'page'))}
          aria-expanded={open === 'page'}
          className={btn}
          title={t('canvas.addPageTitle')}
        >
          <FileTextIcon size={16} /> <span className={word}>{t('common.page')}</span>
        </button>
        {open === 'page' && (
          <div className={`${pop} left-0 w-64 overflow-hidden`}>
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('canvas.searchPages')}
              className="mb-1 w-full border-b border-line bg-transparent px-2 py-1.5 text-sm text-ink placeholder:text-sub focus-visible:outline-none"
            />
            <div className="nd-scroll max-h-64">
              {matched.length === 0 ? (
                <p className="px-2 py-2 text-xs text-sub">{t('common.noResults')}</p>
              ) : (
                matched.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onAddPage(p.id)
                      setQuery('')
                      setOpen(null)
                    }}
                    className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
                  >
                    <span className="shrink-0 text-[14px] leading-none"><PageIconGlyph page={p} size={14} /></span>
                    <span className="min-w-0 flex-1 truncate">{p.title || t('common.untitled')}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Add link card */}
      <div className="relative max-sm:static">
        <button
          type="button"
          onClick={() => setOpen((v) => (v === 'link' ? null : 'link'))}
          aria-expanded={open === 'link'}
          className={btn}
          title={t('canvas.addLinkTitle')}
        >
          <LinkIcon size={16} /> <span className={word}>{t('canvas.link')}</span>
        </button>
        {open === 'link' && (
          <div className={`${pop} left-0 w-64 p-2`}>
            <input
              autoFocus
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitLink()
                }
              }}
              placeholder="https://example.com"
              className="w-full rounded border border-line bg-transparent px-2 py-1 text-sm text-ink placeholder:text-sub focus-visible:outline-none"
            />
            <button
              type="button"
              onClick={submitLink}
              className="mt-1.5 w-full rounded-md bg-accent-fill px-2 py-1.5 text-sm text-white hover:opacity-90"
            >
              {t('common.add')}
            </button>
          </div>
        )}
      </div>

      <div className="mx-0.5 h-5 w-px bg-line" />

      {/* Color picker (applies to the selected nodes/edges) */}
      <div className="relative max-sm:static">
        <button
          type="button"
          onClick={() => setOpen((v) => (v === 'color' ? null : 'color'))}
          aria-expanded={open === 'color'}
          disabled={selectionCount === 0}
          className={`${btn} disabled:opacity-40`}
          title={t('canvas.pickColor')}
        >
          <PaletteIcon size={16} /> <span className={word}>{t('canvas.color')}</span>
        </button>
        {open === 'color' && (
          <div className={`${pop} left-1/2 flex w-max -translate-x-1/2 gap-1.5 p-2 max-sm:translate-x-0 max-sm:justify-between max-sm:gap-0`}>
            <button
              type="button"
              onClick={() => {
                onSetColor(undefined)
                setOpen(null)
              }}
              title={t('canvas.noColor')}
              aria-label={t('canvas.noColor')}
              className="flex h-6 w-6 items-center justify-center rounded-full border border-line text-sub hover:bg-hover max-sm:h-10 max-sm:w-10"
            >
              <XIcon size={13} />
            </button>
            {CANVAS_PRESETS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => {
                  onSetColor(c.key)
                  setOpen(null)
                }}
                title={c.label}
                aria-label={c.label}
                className="h-6 w-6 rounded-full border border-line transition-transform hover:scale-110 max-sm:h-10 max-sm:w-10"
                style={{ background: c.hex }}
              />
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={onDelete}
        disabled={selectionCount === 0}
        className={`${btn} hover:!text-red-600 dark:hover:!text-red-400 disabled:opacity-40`}
        title={t('canvas.deleteSelectionTitle')}
      >
        <TrashIcon size={16} /> <span className={word}>{t('common.delete')}</span>
      </button>
    </div>
  )
}
