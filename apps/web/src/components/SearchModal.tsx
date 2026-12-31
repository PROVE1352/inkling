import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { usePages, useSearch } from '../api'
import type { PageMetaDTO } from '@inkling/shared'
import { nameMatches } from '../lib/shortcuts/search'
import { highlight } from '../lib/highlight'
import { PageIconGlyph } from './PageIconGlyph'
import { recentPages } from '../lib/recentPages'
import { relativeTime } from '../lib/time'
import { availableCommands, useSettingsItems } from './commandList'
import { fromMatch, pagePath, searchTerms } from '../lib/searchText'
import { SearchWindow, searchGroup, searchRow } from './SearchWindow'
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

  // The arrow keys can go past the edge of the list
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const byId = useMemo(() => new Map((pages.data ?? []).map((p) => [p.id, p])), [pages.data])
  const listId = useId()

  if (!open) return null

  const asked = titleMode ? query : debounced
  const has = (text: string) => searchTerms(asked).some((w) => text.toLowerCase().includes(w.toLowerCase()))
  /** Why this page is here: the words in its text, else its other name, else where it is. */
  const why = (page: PageMetaDTO & { snippet?: string }) => {
    if (recent) return null
    if (page.snippet && has(page.snippet)) return highlight(fromMatch(page.snippet, asked), asked)
    const alias = has(page.title) ? undefined : (page.aliases ?? []).find(has)
    if (alias) return highlight(alias, asked)
    return pagePath(byId, page.parentId, t('common.untitled')) || page.snippet || null
  }
  const optionId = (i: number) => `${listId}-${i}`

  return (
    <SearchWindow
      boxRef={boxRef}
      label={titleMode ? t('search.quickSwitch') : t('common.search')}
      data-search-mode={mode}
      onClose={onClose}
      busy={!titleMode && search.isFetching && <Spinner size={15} />}
      input={{
        ref: inputRef,
        value: query,
        onChange: (e) => setQuery(e.target.value),
        role: 'combobox',
        'aria-expanded': count > 0,
        'aria-controls': listId,
        'aria-autocomplete': 'list',
        'aria-activedescendant': count > 0 ? optionId(selected) : undefined,
        onKeyDown: (e) => {
          // Enter that ends a Korean syllable belongs to the IME
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setSelected((s) => Math.max(0, Math.min(s + 1, count - 1)))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setSelected((s) => Math.max(s - 1, 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            go(selected)
          }
        },
        placeholder: titleMode ? t('search.quickSwitchPlaceholder') : t('search.placeholder'),
      }}
    >
      <div ref={listRef} id={listId} role="listbox" aria-label={titleMode ? t('search.quickSwitch') : t('common.search')} className="nd-scroll min-h-0 flex-1">
        {recent && results.length > 0 && <div className={searchGroup}>{t('home.recent')}</div>}
        {results.length === 0 && commands.length > 0 ? null : results.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-sub">
            {recent ? t('search.typeToSearch') : waiting ? t('search.searching') : t('common.noResults')}
          </p>
        ) : (
          results.map((page, i) => {
            const reason = why(page)
            return (
              <button
                key={page.id}
                id={optionId(i)}
                type="button"
                role="option"
                aria-selected={i === selected}
                data-index={i}
                tabIndex={-1}
                onMouseEnter={() => setSelected(i)}
                onClick={() => go(i)}
                className={searchRow(i === selected)}
              >
                <span className="flex w-5 shrink-0 justify-center text-[15px] leading-none text-sub">
                  <PageIconGlyph page={page} size={16} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{highlight(page.title || t('common.untitled'), recent ? '' : asked)}</span>
                  {reason && <span className="truncate text-xs text-sub">{reason}</span>}
                </span>
                <span className="shrink-0 text-xs text-sub">{relativeTime(page.updatedAt)}</span>
              </button>
            )
          })
        )}
        {commands.length > 0 && (
          <>
            <div className={searchGroup}>{t('palette.commands')}</div>
            {commands.map((c, j) => {
              const i = results.length + j
              return (
                <button
                  key={c.key}
                  id={optionId(i)}
                  type="button"
                  role="option"
                  aria-selected={i === selected}
                  data-index={i}
                  data-command={c.id}
                  tabIndex={-1}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => go(i)}
                  className={searchRow(i === selected)}
                >
                  <span className="flex w-5 shrink-0 justify-center text-sub">{c.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{highlight(c.label, debounced)}</span>
                  {c.hint && <span className="shrink-0 text-xs text-sub pointer-coarse:hidden">{c.hint}</span>}
                </button>
              )
            })}
          </>
        )}
      </div>
    </SearchWindow>
  )
}
