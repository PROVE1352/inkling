import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { usePages, useSearch } from '../api'
import type { PageMetaDTO } from '@inkling/shared'
import { nameMatches } from '../lib/shortcuts/search'
import { highlight } from '../lib/highlight'
import { PageIconGlyph } from './PageIconGlyph'
import { recentPages } from '../lib/recentPages'
import { relativeTime } from '../lib/time'
import { availableCommands, useSettingsItems } from './commandList'
import { SearchIcon } from './Icons'
import { useDismiss } from '../lib/useDismiss'
import { Spinner } from './Spinner'
import { useT } from '../i18n'

// mode: 'all' = server search (title + body snippet, ⌘K·⌘⇧F) / 'title' = quick switcher (⌘O) —
// filters titles and aliases of the already-loaded page list instantly. Empty input, either mode → most
// recently edited.
export type SearchMode = 'all' | 'title'

export function SearchModal({
  open,
  onClose,
  wsId,
  initialQuery = '',
  mode = 'all',
}: {
  open: boolean
  onClose: () => void
  wsId: string
  initialQuery?: string
  mode?: SearchMode
}) {
  const t = useT()
  const navigate = useNavigate()
  const [query, setQuery] = useState(initialQuery)
  const [debounced, setDebounced] = useState(initialQuery)
  const [selected, setSelected] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const timerRef = useRef<number | undefined>(undefined)

  // Apply the initial query + focus when opened
  useEffect(() => {
    if (!open) return
    setQuery(initialQuery)
    setDebounced(initialQuery)
    setSelected(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open, initialQuery])

  // 250 ms debounce
  useEffect(() => {
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setDebounced(query), 250)
    return () => window.clearTimeout(timerRef.current)
  }, [query])

  const titleMode = mode === 'title'
  const search = useSearch(wsId, titleMode ? '' : debounced)
  const pages = usePages(wsId)
  // Quick switcher: uses the raw input without debounce (the list is already in memory)
  const titleResults = useMemo<(PageMetaDTO & { snippet?: string })[]>(() => {
    const q = query.trim().toLowerCase()
    if (!q) return recentPages(pages.data, 12)
    if (!titleMode) return []
    const alive = (pages.data ?? []).filter((p) => !p.deletedAt)
    const hit = (p: PageMetaDTO) =>
      (p.title || t('common.untitled')).toLowerCase().includes(q) ||
      (p.aliases ?? []).some((a) => a.toLowerCase().includes(q))
    // Titles that start with the query come first
    const starts = (p: PageMetaDTO) => ((p.title || '').toLowerCase().startsWith(q) ? 0 : 1)
    return alive
      .filter(hit)
      .sort((a, b) => starts(a) - starts(b) || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 20)
  }, [titleMode, query, pages.data, t])
  // Nothing typed yet: the pages edited last, as in ⌘O. Typed but not asked yet (the debounce): no results,
  // never those of the text before it.
  const recent = !query.trim()
  const waiting = !titleMode && !recent && (search.isFetching || !debounced.trim())
  const results = useMemo(
    () => (titleMode || recent ? titleResults : debounced.trim() ? (search.data ?? []) : []),
    [titleMode, recent, titleResults, debounced, search.data],
  )

  const settings = useSettingsItems(wsId)
  // ⌘K also finds what the app can do and the parts of the settings by name ("내보내기", "audit"), after the pages and only a few: the whole
  // list is ⌘P. Not while the pages are still being asked for, or Enter would run a command instead of opening one.
  const commands = useMemo(
    () =>
      open && !titleMode && !recent && !waiting
        ? nameMatches([...availableCommands(t).filter((c) => !c.command?.startsWith('editor.')), ...settings], debounced).slice(0, 6)
        : [],
    [open, titleMode, recent, waiting, debounced, settings, t],
  )
  const count = results.length + commands.length

  useEffect(() => {
    setSelected(0)
  }, [results])

  const go = (index: number) => {
    const command = commands[index - results.length]
    if (command) {
      onClose()
      command.run()
      return
    }
    const page = results[index]
    if (!page) return
    onClose()
    navigate(`/w/${wsId}/p/${page.id}`)
  }

  // also when the focus is not in the search box
  const boxRef = useRef<HTMLDivElement>(null)
  useDismiss(boxRef, open, onClose, false)

  if (!open) return null

  return createPortal(
    <div
      className="nd-backdrop fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-2 pt-3 sm:p-4 sm:pt-[12dvh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-label={titleMode ? t('search.quickSwitch') : t('common.search')}
        data-search-mode={mode}
        className="nd-dialog flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg sm:max-h-[70dvh] flex-col overflow-hidden rounded-xl border border-line bg-app shadow-xl"
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          <SearchIcon size={18} className="shrink-0 text-sub" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSelected((s) => Math.min(s + 1, count - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSelected((s) => Math.max(s - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                go(selected)
              }
            }}
            placeholder={titleMode ? t('search.quickSwitchPlaceholder') : t('search.placeholder')}
            className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-sub focus-visible:outline-none"
          />
          {!titleMode && search.isFetching && <Spinner size={15} />}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {recent && results.length > 0 && (
            <p className="px-2 pb-1 pt-1.5 text-xs font-semibold text-sub">{t('home.recent')}</p>
          )}
          {results.length === 0 && commands.length > 0 ? null : results.length === 0 ? (
            <p className="px-3 py-6 text-center text-xs text-sub">
              {recent ? t('search.typeToSearch') : waiting ? t('search.searching') : t('common.noResults')}
            </p>
          ) : (
            results.map((page, i) => (
              <button
                key={page.id}
                type="button"
                onMouseEnter={() => setSelected(i)}
                onClick={() => go(i)}
                className={`nd-menu-row flex w-full items-start gap-2 py-2 text-left text-sm ${
                  i === selected ? 'bg-active text-ink' : 'text-ink hover:bg-hover'
                }`}
              >
                <span className="shrink-0 pt-px text-[15px] leading-none">
                  <PageIconGlyph page={page} size={15} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {highlight(page.title || t('common.untitled'), titleMode || recent ? query : debounced)}
                    </span>
                    <span className="shrink-0 text-xs text-sub">
                      {relativeTime(page.updatedAt)}
                    </span>
                  </span>
                  {page.snippet ? (
                    <span className="mt-0.5 block truncate text-xs text-sub">
                      {highlight(page.snippet, debounced)}
                    </span>
                  ) : null}
                </span>
              </button>
            ))
          )}
          {commands.length > 0 && (
            <>
              <p className="px-2 pb-1 pt-2.5 text-xs font-semibold text-sub">{t('palette.commands')}</p>
              {commands.map((c, j) => {
                const i = results.length + j
                return (
                  <button
                    key={c.key}
                    type="button"
                    data-command={c.id}
                    onMouseEnter={() => setSelected(i)}
                    onClick={() => go(i)}
                    className={`nd-menu-row flex w-full items-center gap-2 py-2 text-left text-sm text-ink ${
                      i === selected ? 'bg-active' : 'hover:bg-hover'
                    }`}
                  >
                    <span className="flex w-[15px] shrink-0 justify-center text-sub">{c.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{highlight(c.label, debounced)}</span>
                    {c.hint && <span className="shrink-0 text-xs text-sub pointer-coarse:hidden">{c.hint}</span>}
                  </button>
                )
              })}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
