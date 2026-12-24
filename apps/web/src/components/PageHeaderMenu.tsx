import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useT } from '../i18n'
import { ChevronDownIcon, MoreHorizontalIcon } from './Icons'
import { MenuShortcut, ariaKeys } from './MenuShortcut'
import { Popover } from './Popover'

export type HeaderMenuItem = {
  label: string
  icon: ReactNode
  active?: boolean
  /** A state that can be on (lock set, following): said at the end of the item */
  checked?: boolean
  /** What the end of the item says while `checked` (default "On") */
  state?: string
  onSelect: () => void
  testId?: string
  /** Registry command id: its key is shown at the end of the item (docs/adr/1403-*) */
  shortcut?: string
}

// Top bar ⋯ menu (all widths). `groups` are the everyday page actions, a line between them; `more` holds
// the occasional tools (split, present, what an agent reads, verify, PDF) behind one "More" item that
// opens in place. They are palette commands too, so they can be found by name without the menu. On phones
// the first group also takes share and the panel, to leave room for the breadcrumb.
// `badge` puts a small dot on the button when a folded-away state is on (locked, following).
export function PageHeaderMenu({
  groups,
  more,
  footer,
  badge = false,
}: {
  groups: HeaderMenuItem[][]
  more: HeaderMenuItem[]
  footer?: ReactNode
  badge?: boolean
}) {
  const t = useT()
  // how it was opened: the keyboard starts on the first item, a press leaves every item unmarked
  const [open, setOpen] = useState<'mouse' | 'keys' | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // the arrow keys work after a mouse press as well
    if (open === 'mouse') listRef.current?.focus({ preventScroll: true })
  }, [open])

  const close = () => {
    setOpen(null)
    setMoreOpen(false)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    const onMore = items[at]?.hasAttribute('data-more')
    if (e.key === 'ArrowRight' && onMore) setMoreOpen(true)
    else if (e.key === 'ArrowLeft' && moreOpen) {
      items.find((el) => el.hasAttribute('data-more'))?.focus()
      setMoreOpen(false)
    } else if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus()
    else if (e.key === 'ArrowUp') items[at <= 0 ? items.length - 1 : at - 1]?.focus()
    else if (e.key === 'Home') items[0]?.focus()
    else if (e.key === 'End') items[items.length - 1]?.focus()
    else return
    e.preventDefault()
  }

  const row =
    'flex min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm text-ink transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none sm:min-h-9'
  const stateText = (text: string) => <span className="shrink-0 pl-2 text-xs font-medium text-accent">{text}</span>

  const item = (it: HeaderMenuItem) => {
    const on = it.active || it.checked
    return (
      <button
        key={it.label}
        type="button"
        role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={it.checked}
        data-testid={it.testId}
        aria-keyshortcuts={it.shortcut ? ariaKeys(it.shortcut) : undefined}
        onClick={() => {
          it.onSelect()
          close()
        }}
        className={row}
      >
        <span className={`flex w-5 shrink-0 justify-center ${on ? 'text-accent' : 'text-sub'}`}>{it.icon}</span>
        <span className="min-w-0 flex-1 truncate">{it.label}</span>
        {it.checked && stateText(it.state ?? t('page.menuOn'))}
        {/* no keyboard to speak of on a phone, and the label needs the room */}
        {it.shortcut && <MenuShortcut id={it.shortcut} className="max-sm:hidden" />}
      </button>
    )
  }

  const shown = groups.filter((g) => g.length > 0)
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        // a click made by Enter or Space has no click count
        onClick={(e) => (open ? close() : setOpen(e.detail === 0 ? 'keys' : 'mouse'))}
        aria-label={t('common.more')}
        aria-haspopup="menu"
        aria-expanded={!!open}
        title={t('common.more')}
        data-testid="page-more-menu"
        className={`shrink-0 rounded-md p-1.5 transition duration-150 hover:bg-hover hover:text-ink active:scale-[.98] ${
          open ? 'bg-hover text-ink' : 'text-sub'
        }`}
      >
        <span className="relative block">
          <MoreHorizontalIcon size={18} />
          {badge && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
        </span>
      </button>
      {open && (
        <Popover anchorRef={btnRef} align="end" onClose={close} autoFocus={open === 'keys'} className="w-60">
          <div ref={listRef} role="menu" aria-label={t('common.more')} tabIndex={-1} onKeyDown={onKeyDown} className="py-1 outline-none">
            {shown.map((g, i) => (
              <div key={i} role="group" className={i > 0 ? 'mt-1 border-t border-line pt-1' : ''}>
                {g.map(item)}
              </div>
            ))}
            {more.length > 0 && (
              <div role="group" className={shown.length > 0 ? 'mt-1 border-t border-line pt-1' : ''}>
                <button
                  type="button"
                  role="menuitem"
                  aria-expanded={moreOpen}
                  data-more
                  data-testid="page-more-tools"
                  onClick={() => setMoreOpen((v) => !v)}
                  className={row}
                >
                  <span className="flex w-5 shrink-0 justify-center text-sub">
                    <span className={`flex transition-transform duration-150 ${moreOpen ? '' : '-rotate-90'}`}>
                      <ChevronDownIcon size={16} />
                    </span>
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t('page.moreTools')}</span>
                  {!moreOpen && more.some((it) => it.checked) && stateText(t('page.menuOn'))}
                </button>
                {moreOpen && more.map(item)}
              </div>
            )}
            {footer}
          </div>
        </Popover>
      )}
    </>
  )
}
