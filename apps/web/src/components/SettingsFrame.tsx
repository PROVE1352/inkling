import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Link, useLocation, useNavigate, type To } from 'react-router'
import { useT } from '../i18n'
import { findSettings } from '../lib/settingsIndex'
import { useSettingsWindow } from '../lib/settingsWindow'
import { ChevronRightIcon, SearchIcon, XIcon } from './Icons'
import { BackButton } from './NavButtons'
import { IconButton } from './ui/Button'
import { ScreenHeader } from './ui/Screen'
import './settings.css'

// The frame of the settings of a person, of a workspace and of the server (docs/adr/2947-*, docs/UI.md). On a wide
// window it fills the settings window (SettingsWindow.tsx): whose settings, the search and the list at the left, the open
// section at the right. On a phone the list is its own screen and a section opens over it.

export type SettingsPart = {
  id: string
  label: string
  icon: ReactNode
  /** at the end of its row: a count, or what waits there */
  end?: ReactNode
  /** names of what is in it, for the search (lib/settingsIndex.ts) */
  rows?: string[]
}
export type SettingsPartGroup = { label?: string; parts: SettingsPart[] }

/**
 * Leave the screen, or on a phone go from a section back to the list. `list` is the address without a section. The step
 * from the list is undone when that is how we got here; opened by a link, the entry is replaced, so the browser's own
 * back still leaves.
 */
function useSettingsBack(home: string, list: To) {
  const navigate = useNavigate()
  const fromList = (useLocation().state as { fromList?: boolean } | null)?.fromList === true
  return {
    leave: () => {
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
      if (idx > 0) navigate(-1)
      else navigate(home)
    },
    toList: () => {
      if (fromList) navigate(-1)
      else navigate(list, { replace: true })
    },
  }
}

/** Named groups of the open section, in their order, and the one being read. */
type InSection = { names: string[]; at: number }
const NONE: InSection = { names: [], at: 0 }

/** With fewer names than this the list does not say them: the section is seen at a glance. */
const NAMES_FROM = 3

function useInSection(content: RefObject<HTMLDivElement | null>, active: string | null): InSection & { go: (i: number) => void } {
  const [state, setState] = useState<InSection>(NONE)
  // a name that was pressed stays the marked one, though the end of the section cannot be scrolled to its place
  const pressed = useRef<number | null>(null)
  const groups = useCallback(() => [...(content.current?.querySelectorAll<HTMLElement>('[data-group]') ?? [])], [content])
  const named = useCallback(() => groups().filter((g) => g.dataset.group), [groups])

  useLayoutEffect(() => {
    const box = content.current
    if (!box || !active) return setState(NONE)
    pressed.current = null
    const read = () => {
      const all = groups()
      for (const [i, g] of all.entries()) g.toggleAttribute('data-first', i === 0)
      const list = named()
      const top = box.getBoundingClientRect().top
      const seen = list.findLastIndex((g) => g.getBoundingClientRect().top - top < 80)
      const atEnd = box.scrollHeight > box.clientHeight && box.scrollTop + box.clientHeight >= box.scrollHeight - 2
      const at = pressed.current ?? (atEnd ? list.length - 1 : Math.max(0, seen))
      const names = list.map((g) => g.dataset.group ?? '')
      setState((was) => (was.at === at && was.names.length === names.length && was.names.every((n, i) => n === names[i]) ? was : { names, at }))
    }
    const byHand = () => {
      pressed.current = null
    }
    read()
    // rows arrive after their data
    const seen = new MutationObserver(read)
    seen.observe(box, { childList: true, subtree: true, attributeFilter: ['data-group'] })
    box.addEventListener('scroll', read, { passive: true })
    for (const e of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) box.addEventListener(e, byHand, { passive: true })
    return () => {
      seen.disconnect()
      box.removeEventListener('scroll', read)
      for (const e of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) box.removeEventListener(e, byHand)
    }
  }, [content, active, groups, named])

  const go = (i: number) => {
    pressed.current = i
    setState((was) => ({ ...was, at: i }))
    named()[i]?.scrollIntoView({ block: 'start' })
  }
  return { ...state, go }
}

/** Goes to the row the search found, once it is drawn, and shows for a moment which it is. */
function useFoundRow(content: RefObject<HTMLDivElement | null>, active: string | null) {
  const location = useLocation()
  const row = (location.state as { row?: string } | null)?.row
  useEffect(() => {
    const box = content.current
    if (!row || !active || !box) return
    let found: HTMLElement | undefined
    const show = () => {
      found = [...box.querySelectorAll<HTMLElement>('[data-row], [data-group]')].find((el) => el.dataset.row === row || el.dataset.group === row)
      if (!found) return
      seen.disconnect()
      found.scrollIntoView({ block: found.dataset.group === row ? 'start' : 'center' })
      found.classList.add('nd-set-found')
    }
    const seen = new MutationObserver(show)
    seen.observe(box, { childList: true, subtree: true })
    show()
    // a row that is not there (mail is off, say): the section is open, that is all
    const id = window.setTimeout(() => {
      seen.disconnect()
      found?.classList.remove('nd-set-found')
    }, 2200)
    return () => {
      window.clearTimeout(id)
      seen.disconnect()
      found?.classList.remove('nd-set-found')
    }
    // location.key: the same row found again
  }, [row, active, content, location.key])
}

export function SettingsFrame({
  title,
  whose,
  groups,
  active,
  to,
  list,
  home,
  label,
  above,
  children,
}: {
  title: ReactNode
  /** at the top of the list: whose settings these are */
  whose: { icon: ReactNode; name: string; sub?: string }
  groups: SettingsPartGroup[]
  /** the open section; null on a phone while the list shows */
  active: string | null
  to: (id: string) => To
  /** the address of the list alone */
  list: To
  /** where leaving goes when nothing is behind us */
  home: string
  /** name of the list for screen readers */
  label: string
  /** on a phone, over the list: what cannot wait until a section is opened */
  above?: ReactNode
  /** the open section */
  children: ReactNode
}) {
  const t = useT()
  const over = useSettingsWindow()
  const wide = over !== null
  const back = useSettingsBack(home, list)
  const navigate = useNavigate()
  const navRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const last = useRef<string | null>(null)
  const [query, setQuery] = useState('')
  const parts = useMemo(() => groups.flatMap((g) => g.parts), [groups])
  const name = parts.find((p) => p.id === active)?.label ?? ''
  const inSection = !wide && active !== null
  const inside = useInSection(contentRef, active)
  useFoundRow(contentRef, active)

  // A new section starts at the top. On a phone, focus moves to the section heading when one opens and back
  // to its list item when returning, so a screen reader or keyboard user does not lose their place.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 })
    if (wide) return
    if (active) {
      last.current = active
      headingRef.current?.focus({ preventScroll: true })
    } else if (last.current) {
      navRef.current?.querySelector<HTMLElement>(`[data-section="${last.current}"]`)?.focus()
    }
  }, [active, wide])

  // ↑/↓ (and Home/End) move between list items; Enter opens one, like any link. Tab leaves the list.
  const onNavKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const items = [...(navRef.current?.querySelectorAll<HTMLElement>('[data-section]') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (i < 0) return
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1)
    e.preventDefault()
    items[next]?.focus()
  }

  const found = useMemo(() => findSettings(parts, query), [parts, query])
  const searching = query.trim() !== ''
  const linkState = (row?: string) => ({ ...(wide ? {} : { fromList: true }), ...(row ? { row } : {}) })

  const search = (
    <div className="relative">
      <SearchIcon size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sub" />
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape' && query) {
            // clears the search first; the next one closes the window
            e.preventDefault()
            setQuery('')
          } else if (e.key === 'Enter' && found[0]) {
            e.preventDefault()
            navigate(to(found[0].part), { replace: wide, state: linkState(found[0].row) })
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            navRef.current?.querySelector<HTMLElement>('[data-section]')?.focus()
          }
        }}
        placeholder={t('settings.search')}
        aria-label={t('settings.search')}
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        data-testid="settings-search"
        className="nd-field w-full pl-9! pr-9!"
      />
      {query && (
        <button
          type="button"
          onClick={() => setQuery('')}
          aria-label={t('settings.searchClear')}
          className="nd-tap absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-sub hover:bg-hover hover:text-ink"
        >
          <XIcon size={14} />
        </button>
      )}
    </div>
  )

  const items = searching ? (
    found.length ? (
      <ul className="flex flex-col" data-testid="settings-found">
        {found.map((f, i) => (
          <li key={`${f.part}:${f.label}`}>
            <Link to={to(f.part)} replace={wide} state={linkState(f.row)} data-section={f.part} tabIndex={i === 0 ? 0 : -1} className="nd-row">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{f.label}</span>
                {f.row && <span className="truncate text-xs leading-4 text-sub">{parts.find((p) => p.id === f.part)?.label}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    ) : (
      <p role="status" className="px-2 py-2 text-sm text-sub">
        {t('settings.searchNone')}
      </p>
    )
  ) : (
    groups.map((g, i) => (
      <div key={g.label ?? i}>
        {g.label && <div className="nd-label pl-2!">{g.label}</div>}
        <ul className="flex flex-col">
          {g.parts.map((p) => (
            <li key={p.id}>
              <Link
                to={to(p.id)}
                replace={wide}
                state={linkState()}
                data-section={p.id}
                // One tab stop for the whole list (the open section, or the first item): ↑/↓ move within it.
                tabIndex={p.id === (active ?? parts[0]?.id) ? 0 : -1}
                aria-current={p.id === active ? 'page' : undefined}
                className="nd-row"
              >
                <span className="flex shrink-0 text-sub">{p.icon}</span>
                <span className="min-w-0 flex-1 truncate">{p.label}</span>
                {p.end !== undefined && p.end !== null && <span className="shrink-0 text-xs tabular-nums text-sub">{p.end}</span>}
                <ChevronRightIcon size={16} className="shrink-0 text-sub sm:hidden" />
              </Link>
              {/* what is in a long section; the one being read by weight and colour alone */}
              {wide && p.id === active && inside.names.length >= NAMES_FROM && (
                <ul className="mb-1 mt-0.5 flex flex-col" data-testid="settings-inside">
                  {inside.names.map((n, at) => (
                    <li key={`${at}:${n}`}>
                      <button
                        type="button"
                        onClick={() => inside.go(at)}
                        aria-current={at === inside.at ? 'location' : undefined}
                        className={`flex min-h-7 w-full items-center rounded-md py-0.5 pl-[2.125rem] pr-2 text-left text-[0.8125rem] leading-5 hover:bg-hover hover:text-ink ${at === inside.at ? 'font-medium text-ink' : 'text-sub'}`}
                      >
                        <span className="truncate">{n}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
    ))
  )

  const section = active && (
    <section
      key={active}
      aria-labelledby="settings-section-title"
      className={`nd-enter nd-set-body w-full ${wide ? 'px-4 pb-14 pt-6 md:px-8' : 'pb-16 pt-2'}`}
    >
      {!wide && (
        <h2 id="settings-section-title" ref={headingRef} tabIndex={-1} className="sr-only focus:outline-none">
          {name}
        </h2>
      )}
      {children}
    </section>
  )

  if (over) {
    return (
      <>
        <nav aria-label={label} className="nd-set-side flex w-[17rem] shrink-0 flex-col">
          <div className="flex shrink-0 items-center gap-3 px-5 pb-3 pt-5">
            <span className="flex shrink-0">{whose.icon}</span>
            <span className="min-w-0">
              <span className="block truncate text-[0.9375rem] font-semibold leading-5 text-ink">{whose.name}</span>
              {whose.sub && <span className="block truncate text-xs leading-5 text-sub">{whose.sub}</span>}
            </span>
          </div>
          <div className="shrink-0 px-3 pb-2">{search}</div>
          <div ref={navRef} onKeyDown={onNavKey} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-5 pt-1">
            {items}
          </div>
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line pl-8 pr-4 md:pl-12">
            <h2 id="settings-section-title" className="min-w-0 truncate text-base font-semibold text-ink">
              {name}
            </h2>
            <IconButton label={t('common.close')} onClick={over.close} data-testid="settings-close">
              <XIcon size={18} />
            </IconButton>
          </header>
          <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto">
            {section}
          </div>
        </div>
      </>
    )
  }

  return (
    <div className="nd-set flex h-full min-h-0 flex-col">
      {/* One back button. On a phone inside a section it returns to the section list, in the installed app too,
          whose own back arrow steps aside; otherwise it leaves, or the app's arrow does. */}
      <ScreenHeader
        title={inSection ? name : title}
        nav={!inSection}
        back={<BackButton onClick={inSection ? back.toList : back.leave} label={inSection ? t('settings.backToList') : undefined} />}
      />
      <div className="flex min-h-0 flex-1">
        <nav aria-label={label} className={`${active ? 'hidden' : 'flex'} min-h-0 w-full shrink-0 flex-col overflow-y-auto`}>
          {above && <div className="px-3 pt-2">{above}</div>}
          <div className="px-3 pt-2">{search}</div>
          <div ref={navRef} onKeyDown={onNavKey} className="flex flex-col gap-4 px-2 pb-10 pt-3">
            {items}
          </div>
        </nav>
        <div ref={contentRef} className={`${active ? 'block' : 'hidden'} nd-under-bar min-h-0 min-w-0 flex-1 overflow-y-auto`}>
          {section}
        </div>
      </div>
    </div>
  )
}
