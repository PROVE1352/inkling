import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useT } from '../i18n'
import { flyoutPlace } from '../lib/pageMenu'
import { ChevronRightIcon } from './Icons'
import { MenuShortcut, ariaKeys } from './MenuShortcut'
import { WaitingDot } from './WaitingDot'

export type MenuItem = {
  id: string
  label: string
  icon: ReactNode
  /** a state that can be on (lock set, following): said at the end of the item */
  checked?: boolean
  /** what the end of the item says while `checked` (default "On") */
  state?: string
  /** registry command whose key is shown at the end (docs/adr/1403-*) */
  shortcut?: string
  danger?: boolean
  /** a choice that stands inside another one: how deep */
  depth?: number
  /** so many AI access requests wait behind this item */
  waiting?: number
  onSelect: () => void
  testId?: string
}
export type MenuSub = { id: string; label: string; icon: ReactNode; groups: MenuItem[][] }
export type MenuEntry = MenuItem | MenuSub

const isSub = (e: MenuEntry): e is MenuSub => 'groups' in e

const row =
  'nd-menu-row flex min-h-8 w-full items-center gap-2.5 text-left text-sm hover:bg-hover focus-visible:bg-hover focus-visible:outline-none'

/** The box this list stands in: a column that does not scroll itself, so nothing is ever cut at its border. */
export const MENU_BOX = 'flex w-60 flex-col overflow-hidden'

/** How long the pointer rests on another item before a submenu opens, and before an open one gives way: on the
    way to it the pointer crosses the items below. */
const OPEN_MS = 120
const SWITCH_MS = 260

/**
 * The list of a menu with submenus (docs/adr/2691-*). A submenu opens beside the menu, by pointing, pressing or →;
 * where there is no room beside it (a phone) it takes the place of the list, with a way back on top. ← goes back.
 * The box around it (place, closing, Escape) belongs to the caller; it holds nothing but this.
 */
export function MenuList({
  groups,
  label,
  onClose,
  focus = 'list',
  maxHeight,
  footer,
  restoreFocus = false,
}: {
  groups: MenuEntry[][]
  label: string
  onClose: () => void
  /** 'first': opened with the keyboard. 'list': the arrow keys work, no item is marked yet. */
  focus?: 'list' | 'first'
  /** for the scrolling part, where the box does not limit it */
  maxHeight?: number
  footer?: ReactNode
  /** give the focus back on closing (a Popover does it itself) */
  restoreFocus?: boolean
}) {
  const t = useT()
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const flyRef = useRef<HTMLDivElement>(null)
  const [sub, setSub] = useState<{ id: string; inline: boolean; keys: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const stopTimer = () => window.clearTimeout(timer.current)
  useEffect(() => stopTimer, [])

  const shown = groups.filter((g) => g.length > 0)
  const open = sub && shown.flat().find((e): e is MenuSub => isSub(e) && e.id === sub.id)

  // How it was opened decides once; the focus goes back when it closes.
  const startOn = useRef(focus)
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = rootRef.current
    // next frame: the box is still being placed and a hidden one cannot take the focus
    const id = requestAnimationFrame(() => {
      const first = startOn.current === 'first' && listRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')
      ;(first || listRef.current)?.focus({ preventScroll: true })
    })
    return () => {
      cancelAnimationFrame(id)
      if (!restoreFocus) return
      const now = document.activeElement
      if ((!now || now === document.body || root?.contains(now)) && before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [restoreFocus])

  const openSub = (id: string, keys: boolean) => {
    stopTimer()
    const box = rootRef.current?.parentElement?.getBoundingClientRect()
    // measured with the width every menu of this kind has; its height plays no part in the side
    const room = box && flyoutPlace({ menu: box, itemTop: 0, width: 240, height: 0, view: { width: window.innerWidth, height: window.innerHeight } })
    setSub({ id, inline: !room, keys })
  }
  const closeSub = () => {
    stopTimer()
    const id = sub?.id
    setSub(null)
    // after the list is back (a submenu in its place)
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-sub="${id}"]`)?.focus({ preventScroll: true }))
  }

  // Beside its item, before paint. Taller than the window: it scrolls inside.
  useLayoutEffect(() => {
    if (!sub) return
    if (sub.inline) {
      const back = listRef.current?.querySelector<HTMLElement>('[data-back]')
      ;(sub.keys ? back : listRef.current)?.focus({ preventScroll: true })
      return
    }
    const el = flyRef.current
    const box = rootRef.current?.parentElement?.getBoundingClientRect()
    const trigger = rootRef.current?.querySelector(`[data-sub="${sub.id}"]`)
    if (!el || !box || !trigger) return
    const pad = parseFloat(getComputedStyle(el).paddingTop) + 1
    const p = flyoutPlace({
      menu: box,
      itemTop: trigger.getBoundingClientRect().top - pad,
      width: el.offsetWidth,
      height: el.offsetHeight,
      view: { width: window.innerWidth, height: window.innerHeight },
    })
    if (!p) return
    el.style.left = `${p.left}px`
    el.style.top = `${p.top}px`
    el.style.maxHeight = `${p.maxHeight}px`
    if (sub.keys) el.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true })
  }, [sub])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The menu of a tree row is a portal of that row: without this the tree would move, open or delete the row as
    // well. Escape and Tab belong to the box.
    if (e.key !== 'Escape' && e.key !== 'Tab' && !e.metaKey && !e.ctrlKey) e.stopPropagation()
    const now = document.activeElement as HTMLElement | null
    const inFly = !!now && !!flyRef.current?.contains(now)
    const scope = inFly ? flyRef.current : listRef.current
    const items = [...(scope?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
    const at = items.indexOf(now as HTMLElement)
    const go = (el: HTMLElement | undefined) => {
      if (sub && !inFly && !sub.inline) setSub(null)
      el?.focus()
    }
    if (e.key === 'ArrowRight') {
      const id = now?.getAttribute('data-sub')
      if (!id) return
      openSub(id, true)
    } else if (e.key === 'ArrowLeft') {
      if (!sub) return
      closeSub()
    } else if (e.key === 'ArrowDown') go(items[(at + 1) % items.length])
    else if (e.key === 'ArrowUp') go(items[at <= 0 ? items.length - 1 : at - 1])
    else if (e.key === 'Home') go(items[0])
    else if (e.key === 'End') go(items[items.length - 1])
    else return
    e.preventDefault()
  }

  // Pointing at an item: its submenu opens, another item closes it. A finger only presses.
  const onPointerOver = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || sub?.inline) return
    stopTimer()
    const target = e.target as Element
    if (flyRef.current?.contains(target)) return
    const over = target.closest<HTMLElement>('[role^="menuitem"]')
    if (!over) return
    const id = over.getAttribute('data-sub')
    if (id === (sub?.id ?? null)) return
    timer.current = window.setTimeout(() => (id ? openSub(id, false) : setSub(null)), sub ? SWITCH_MS : OPEN_MS)
  }

  const end = (it: MenuItem) => (
    <>
      {!!it.waiting && <WaitingDot count={it.waiting} inline className="shrink-0 pl-2" />}
      {it.checked && <span className="shrink-0 pl-2 text-xs font-medium text-accent">{it.state ?? t('page.menuOn')}</span>}
      {/* no keyboard to speak of on a phone, and the label needs the room */}
      {it.shortcut && <MenuShortcut id={it.shortcut} className="max-sm:hidden" />}
    </>
  )
  const item = (it: MenuItem) => (
    <button
      key={it.id}
      type="button"
      role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={it.checked}
      aria-keyshortcuts={it.shortcut ? ariaKeys(it.shortcut) : undefined}
      data-item={it.id}
      data-testid={it.testId}
      onClick={() => {
        onClose()
        it.onSelect()
      }}
      className={`${row} ${it.danger ? 'text-red-600' : 'text-ink'}`}
    >
      <span className={`flex w-5 shrink-0 justify-center ${it.danger ? '' : it.checked ? 'text-accent' : 'text-sub'}`}>{it.icon}</span>
      <span className="min-w-0 flex-1 truncate" style={it.depth ? { paddingLeft: it.depth * 14 } : undefined}>{it.label}</span>
      {end(it)}
    </button>
  )
  const trigger = (s: MenuSub) => {
    const isOpen = open?.id === s.id
    const on = s.groups.flat().find((it) => it.checked)
    return (
      <button
        key={s.id}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        data-sub={s.id}
        // a click made by Enter or Space has no click count
        onClick={(e) => openSub(s.id, e.detail === 0)}
        className={`${row} text-ink ${isOpen ? 'bg-hover' : ''}`}
      >
        <span className="flex w-5 shrink-0 justify-center text-sub">{s.icon}</span>
        <span className="min-w-0 flex-1 truncate">{s.label}</span>
        {on && !isOpen && <span className="shrink-0 pl-2 text-xs font-medium text-accent">{on.state ?? t('page.menuOn')}</span>}
        <ChevronRightIcon size={15} className="shrink-0 text-sub" />
      </button>
    )
  }
  const body = (list: MenuEntry[][]) =>
    list
      .filter((g) => g.length > 0)
      .map((g, i) => (
        <Fragment key={i}>
          {i > 0 && <div role="separator" className="nd-menu-sep" />}
          <div role="group">{g.map((e) => (isSub(e) ? trigger(e) : item(e)))}</div>
        </Fragment>
      ))

  const inline = open && sub?.inline ? open : null
  return (
    <div ref={rootRef} className="flex min-h-0 flex-col" onKeyDown={onKeyDown} onPointerOver={onPointerOver} onPointerLeave={stopTimer}>
      <div
        ref={listRef}
        key={inline?.id ?? 'top'}
        role="menu"
        aria-label={inline?.label ?? label}
        tabIndex={-1}
        // an open submenu stands beside an item that would scroll away
        onWheel={sub && !sub.inline ? () => setSub(null) : undefined}
        className="nd-scroll min-h-0 outline-none"
        style={{ maxHeight }}
      >
        {inline ? (
          <div className="nd-fade">
            <button type="button" role="menuitem" data-back aria-label={t('menu.back', { name: inline.label })} onClick={closeSub} className={`${row} font-medium text-ink`}>
              <span className="flex w-5 shrink-0 justify-center text-sub">
                <ChevronRightIcon size={16} className="rotate-180" />
              </span>
              <span className="min-w-0 flex-1 truncate">{inline.label}</span>
            </button>
            <div role="separator" className="nd-menu-sep" />
            {body(inline.groups)}
          </div>
        ) : (
          <>
            {body(shown)}
            {footer}
          </>
        )}
      </div>
      {open && !sub?.inline && (
        // Inside the box in the DOM, so presses and focus in it count as inside; position: fixed, so the box does not clip it.
        <div ref={flyRef} key={open.id} className={`nd-pop nd-menu fixed z-10 origin-top-left ${MENU_BOX}`} data-testid={`menu-${open.id}`}>
          <div role="menu" aria-label={open.label} className="nd-scroll min-h-0">
            {body(open.groups)}
          </div>
        </div>
      )}
    </div>
  )
}
