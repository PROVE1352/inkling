import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { SIDEBAR_MENU_IDS, type PageScope, type SidebarMenuId } from '@inkling/shared'
import {
  useBookmarks,
  useCreatePage,
  useDue,
  usePages,
  useWorkspaces,
  useSharedList,
} from '../api'
import { useDailyNote } from '../lib/dailyNote'
import { useDismiss } from '../lib/useDismiss'
import { useNewPage } from '../lib/newPage'
import { useQuickNote } from './quickNote/QuickNote'
import { openNewDatabase } from '../lib/newDatabase'
import { PageIconGlyph } from './PageIconGlyph'
import { useShortcutKeys, withShortcut } from '../lib/shortcuts'
import { MenuShortcut } from './MenuShortcut'
import { useT } from '../i18n'
import { useSaveSidebarPrefs, useSidebarPrefs } from '../sidebarApi'
import { useSidebarDefaultHidden } from '../onboarding/api'
import {
  compactSidebarFooter,
  resolveSidebarMenu,
  rowsOutOfView,
  setEntryHidden,
  sidebarLayout,
  sidebarTreeMinHeight,
  type SidebarCardSize,
  toSidebarPrefs,
  visibleSidebarMenu,
} from '../lib/sidebarMenu'
import { toast } from '../lib/toast'
import { SIDEBAR_MENU_META, isSidebarMenuId } from './sidebarMenus'
import { SidebarMenuPopup, useMenuContextTrigger, type MenuCtx } from './SidebarMenuContext'
import { AccountMenu } from './AccountMenu'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { InstanceBadge } from './InstanceBadge'
import { TrialBadge } from './TrialBadge'
import { AccountExpiry } from './AccountExpiry'
import { LegalSidebarLinks } from './legal/LegalLinks'
import { AiRequestsNotice } from './AiAccessModal'
import { PageTree } from './PageTree'
import { TrashModal } from './TrashModal'
import { Spinner } from './Spinner'
import './sidebar.css'
import { TitleHints } from './TitleHints'
import { useLaterList, useThreads } from '../laterApi'
import { OnboardingSidebarEntry } from '../onboarding/SidebarEntry'
import {
  CanvasIcon,
  DatabaseIcon,
  TemplateIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  FolderPlusIcon,
  MoreHorizontalIcon,
  NotePlusIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  TrashIcon,
} from './Icons'

export function Sidebar({
  wsId,
  onOpenSearch,
  onOpenHelp,
  onOpenTemplates,
}: {
  wsId: string
  onOpenSearch: () => void
  onOpenHelp: () => void
  onOpenTemplates: () => void
}) {
  // tooltips and menu items carry the keys; re-render when the user changes one
  useShortcutKeys()
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const graphActive = location.pathname === `/w/${wsId}/graph`
  const tagsActive = location.pathname.startsWith(`/w/${wsId}/tags`)
  const sharedActive = location.pathname === `/w/${wsId}/shared`
  const sharedList = useSharedList(wsId)
  const sharedCount = sharedList.data?.items.length ?? 0
  const dueActive = location.pathname === `/w/${wsId}/due`
  // Due badge (overdue + today) — reuses the Due view's query (staleTime), so no extra request.
  const due = useDue(wsId)
  const dueOverdue = due.data?.counts.overdue ?? 0
  const dueBadge = dueOverdue + (due.data?.counts.today ?? 0)
  const calendarActive = location.pathname === `/w/${wsId}/calendar`
  const activityActive = location.pathname === `/w/${wsId}/activity`
  const teamAgentsActive = location.pathname === `/w/${wsId}/team-agents` || location.pathname.startsWith(`/w/${wsId}/team-agents/`)
  // Later list and followed threads (docs/adr/1410-*, 1412-*): badges = reminders due / threads with new replies.
  const laterActive = location.pathname === `/w/${wsId}/later`
  const threadsActive = location.pathname === `/w/${wsId}/threads`
  const laterList = useLaterList(wsId, 'open')
  const laterDue = laterList.data?.due ?? 0
  const threadList = useThreads(wsId)
  const threadsUnread = threadList.data?.unread ?? 0
  const settingsActive = location.pathname === `/w/${wsId}/settings`
  const workspaces = useWorkspaces()
  const pages = usePages(wsId)
  const bookmarks = useBookmarks(wsId)
  const createPage = useCreatePage(wsId)
  // Open/create the daily note (extracted into a hook shared with the global calendar — M18).
  const { openDaily, busy: dailyBusy } = useDailyNote(wsId)

  const [trashOpen, setTrashOpen] = useState(false)
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [favCollapsed, setFavCollapsed] = useState(() => {
    try {
      return localStorage.getItem('inkling:favCollapsed') === '1'
    } catch {
      return false
    }
  })

  const toggleFav = () => {
    setFavCollapsed((v) => {
      const next = !v
      try {
        localStorage.setItem('inkling:favCollapsed', next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }
  const newMenuRef = useRef<HTMLDivElement>(null)
  const current = workspaces.data?.find((w) => w.id === wsId)
  // Guest (docs/adr/1252-*): only the pages shared with them. Workspace-wide menus, top-level pages,
  // trash and the invite link are member features the server refuses, so they are not shown.
  const guest = current?.role === 'guest'

  useDismiss(newMenuRef, newMenuOpen, () => setNewMenuOpen(false))

  // "New page" — follows the new-page location setting (top level / under current / same folder); shared with ⌘N.
  const { create: newPage, isPending: newPagePending } = useNewPage(wsId)
  const { openNote } = useQuickNote()

  // Per-section [＋]: creates a root page in that scope (shared/private). The split button at the top defaults to shared.
  const newPageInScope = (scope: PageScope) => {
    createPage.mutate(
      { workspaceId: wsId, scope },
      { onSuccess: (page) => navigate(`/w/${wsId}/p/${page.id}`) },
    )
  }

  const newFolder = () => {
    setNewMenuOpen(false)
    createPage.mutate({ workspaceId: wsId, kind: 'folder' })
  }

  const newDatabase = () => {
    setNewMenuOpen(false)
    openNewDatabase({ wsId })
  }

  const newCanvas = () => {
    setNewMenuOpen(false)
    createPage.mutate(
      { workspaceId: wsId, kind: 'canvas' },
      { onSuccess: (page) => navigate(`/w/${wsId}/p/${page.id}`) },
    )
  }

  // Top menus (docs/adr/1020-*): saved order/visibility from the server, merged with this build's menus.
  const sidebarPrefs = useSidebarPrefs()
  const saveSidebar = useSaveSidebarPrefs()
  const defaultHidden = useSidebarDefaultHidden() // + activity and team agents once an agent is connected (docs/adr/2390-*)
  // A question of an agent that waits for me brings Threads up, also where it is hidden (docs/adr/3074-*)
  const asked = !!threadList.data?.questions?.length
  const chosenMenus = visibleSidebarMenu(sidebarPrefs, SIDEBAR_MENU_IDS, defaultHidden, asked ? ['threads'] : []) as SidebarMenuId[]
  // Search is a tile beside "New page" (docs/adr/2950-*): hidden like the others, its place in the order is not used.
  const searchTile = chosenMenus.includes('search')
  // Templates opens a window, and only for who may make pages here
  const visibleMenus = chosenMenus.filter((id) => id !== 'search' && !(guest && id === 'templates'))
  const [menuCtx, setMenuCtx] = useState<MenuCtx | null>(null)
  const closeMenuCtx = useCallback(() => setMenuCtx(null), [])
  const menuTrigger = useMenuContextTrigger(setMenuCtx)
  const hideMenu = (id: SidebarMenuId) => {
    const prev = sidebarPrefs
    const next = toSidebarPrefs(
      setEntryHidden(resolveSidebarMenu(prev, SIDEBAR_MENU_IDS, defaultHidden), id, true),
      SIDEBAR_MENU_IDS,
      prev,
      defaultHidden,
    )
    saveSidebar.mutate(next, {
      onSuccess: () =>
        toast({
          message: t('sidebar.hidden', { name: t(SIDEBAR_MENU_META[id].label) }),
          actionLabel: t('toast.undo'),
          onAction: () => saveSidebar.mutate(prev),
        }),
    })
  }

  // Menus that do not fit above the page tree fold under "More (k)" (docs/adr/1640-*, opened: 1643-*): the tree keeps
  // sidebarTreeMinHeight() of the sidebar whatever menus are on, and below COMPACT_FOOTER_BELOW the footer
  // (trash, shortcuts, settings, account) becomes one row of icons. Heights are measured on the sidebar
  // itself, so the phone drawer and the desktop column follow the same rule.
  const asideRef = useRef<HTMLElement>(null)
  const menusRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const [asideH, setAsideH] = useState(0)
  // bumped on every size change: a width change alone (the footer wrapping at 200 px) must re-measure too
  const [, setResizeTick] = useState(0)
  const [fit, setFit] = useState<{ free: number; rowHeight: number } | null>(null)
  // the "Getting started" card's own sizes (docs/adr/2384-*), reported by the card; null while it is not drawn
  const [cardSize, setCardSize] = useState<SidebarCardSize | null>(null)
  const [menusExpanded, setMenusExpanded] = useState(() => {
    try {
      return localStorage.getItem('inkling:sidebarMenusExpanded') === '1'
    } catch {
      return false
    }
  })
  const toggleMenusExpanded = () => {
    setMenusExpanded((v) => {
      const next = !v
      try {
        localStorage.setItem('inkling:sidebarMenusExpanded', next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }
  // Layout effect: the first paint already has the folded menus, not a frame of the unfolded ones.
  useLayoutEffect(() => {
    const el = asideRef.current
    if (!el) return
    const measure = () => {
      setAsideH(el.clientHeight)
      setResizeTick((n) => n + 1)
    }
    setAsideH(el.clientHeight)
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const compactFooter = compactSidebarFooter(asideH)
  const treeMin = asideH ? sidebarTreeMinHeight(asideH) : 0
  // Every render: what is left for the menus, the tree and the card once the other rows are placed. The
  // menus, the tree and the card are not counted, so the result does not depend on how they are drawn
  // (the card reports its sizes itself, margins included).
  useLayoutEffect(() => {
    const aside = asideRef.current
    if (!aside || !asideH) return
    let fixed = 0
    for (const el of Array.from(aside.children) as HTMLElement[]) {
      if (el === menusRef.current || el === navRef.current || el.hasAttribute('data-sidebar-card')) continue
      const pos = getComputedStyle(el).position
      if (pos === 'fixed' || pos === 'absolute') continue
      fixed += el.getBoundingClientRect().height
    }
    const rowHeight = menusRef.current?.querySelector<HTMLElement>('[data-sidebar-menu]')?.offsetHeight || 32
    const free = Math.floor(asideH - fixed)
    setFit((prev) => (prev && prev.free === free && prev.rowHeight === rowHeight ? prev : { free, rowHeight }))
  })
  const menuActive: Partial<Record<SidebarMenuId, boolean>> = {
    later: laterActive,
    threads: threadsActive,
    graph: graphActive,
    tags: tagsActive,
    shared: sharedActive,
    due: dueActive,
    calendar: calendarActive,
    activity: activityActive,
    'team-agents': teamAgentsActive,
  }
  const menuBadge: Partial<Record<SidebarMenuId, boolean>> = { later: laterDue > 0, threads: threadsUnread > 0, due: dueBadge > 0 }
  // "More" open (docs/adr/1643-*): every menu shows and the tree gives way down to a smaller minimum.
  // Whether the menus fold stays decided by the folded budget, so "Show less" stays put. Only when even
  // that leaves too little room does the list scroll, in whole rows, above a "k more below" row.
  // The "Getting started" card is in the same budget (docs/adr/2384-*): it is drawn open only in what the
  // tree floor and the menus leave, scrolls inside when its items need more, and is drawn folded when
  // not even two items fit. Below COMPACT_FOOTER_BELOW it is not drawn at all.
  const card = compactFooter ? null : cardSize
  const layout = fit
    ? sidebarLayout({
        free: fit.free,
        count: visibleMenus.length,
        rowHeight: fit.rowHeight,
        treeMin,
        expanded: menusExpanded,
        card,
      })
    : null
  const shownMenus = layout ? layout.shown : visibleMenus.length
  const folding = shownMenus < visibleMenus.length
  const foldedMenus = folding ? visibleMenus.slice(shownMenus) : []
  const menusOpen = folding && menusExpanded
  const openLayout = menusOpen ? (layout?.open ?? null) : null
  const navMin = layout ? layout.navMin : treeMin
  const openScrolls = openLayout?.maxHeight != null
  const menusBoxRef = useRef<HTMLDivElement>(null)
  const [outOfView, setOutOfView] = useState({ above: 0, below: 0 })
  const updateOutOfView = useCallback(() => {
    const box = menusBoxRef.current
    const next = box
      ? rowsOutOfView({
          count: box.childElementCount,
          rowHeight: fit?.rowHeight ?? 32,
          scrollTop: box.scrollTop,
          clientHeight: box.clientHeight,
        })
      : { above: 0, below: 0 }
    setOutOfView((prev) => (prev.above === next.above && prev.below === next.below ? prev : next))
  }, [fit?.rowHeight])
  useLayoutEffect(updateOutOfView, [updateOutOfView, openScrolls, openLayout?.maxHeight, visibleMenus.length])
  const hiddenOpenMenus = openScrolls
    ? [...visibleMenus.slice(0, outOfView.above), ...visibleMenus.slice(visibleMenus.length - outOfView.below)]
    : []
  const scrollOpenMenus = () => {
    const box = menusBoxRef.current
    if (!box) return
    const rowH = fit?.rowHeight ?? 32
    if (outOfView.below > 0) box.scrollBy({ top: Math.max(rowH, Math.floor(box.clientHeight / rowH) * rowH), behavior: 'smooth' })
    else box.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // "New page ▾" menu: below the button when it fits, else above it, else as tall as fits with a scroll.
  const newMenuPopRef = useRef<HTMLDivElement>(null)
  const [newMenuPlace, setNewMenuPlace] = useState<{ up: boolean; maxHeight?: number } | null>(null)
  useLayoutEffect(() => {
    if (!newMenuOpen) {
      setNewMenuPlace(null)
      return
    }
    const anchor = newMenuRef.current
    const pop = newMenuPopRef.current
    if (!anchor || !pop) return
    const r = anchor.getBoundingClientRect()
    const h = pop.scrollHeight
    const below = window.innerHeight - r.bottom - 8
    const above = r.top - 8
    if (h <= below) setNewMenuPlace({ up: false })
    else if (above > below) setNewMenuPlace({ up: true, maxHeight: h > above ? above : undefined })
    else setNewMenuPlace({ up: false, maxHeight: below })
  }, [newMenuOpen])

  const footerIcon =
    'flex items-center justify-center rounded-md p-1.5 text-sub transition-colors duration-150 hover:bg-hover hover:text-ink pointer-coarse:size-11'

  /** A number at the end of a menu: red when something is late or due. */
  const count = (n: number, tone: 'red' | 'accent' | 'plain', testId?: string, title?: string) =>
    n > 0 && (
      <span
        data-testid={testId}
        title={title}
        className={`min-w-5 rounded-full px-1.5 text-center text-xs font-medium tabular-nums ${
          tone === 'red'
            ? 'bg-red-500/10 text-red-800 dark:bg-red-500/15 dark:text-red-300'
            : tone === 'accent'
              ? 'bg-accent-fill text-white'
              : 'text-sub'
        }`}
      >
        {n}
      </span>
    )
  const menuEnd: Partial<Record<SidebarMenuId, ReactNode>> = {
    later: count(laterDue, 'red', 'later-badge'),
    threads: count(threadsUnread, 'accent', 'threads-badge'),
    shared: count(sharedCount, 'plain'),
    graph: <MenuShortcut id="app.graph" />,
    due: count(
      dueBadge,
      dueOverdue > 0 ? 'red' : 'plain',
      'due-badge',
      dueOverdue > 0
        ? t('sidebar.dueBadgeOverdue', { overdue: dueOverdue, today: dueBadge - dueOverdue })
        : t('sidebar.dueBadgeToday', { today: dueBadge }),
    ),
  }
  const menuTitle: Partial<Record<SidebarMenuId, string>> = {
    shared: t('sidebar.webSharesTitle'),
    due: t('sidebar.dueTitle'),
    calendar: t('sidebar.calendarTitle'),
    templates: t('sidebar.fromTemplate'),
    activity: t('activity.sidebarTitle'),
    'team-agents': t('teamAgents.sidebarTitle'),
    today: t('sidebar.todayTitle'),
  }
  const longPress = 'pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]'
  const menuButton = (id: SidebarMenuId) => (
    <button
      key={id}
      data-sidebar-menu={id}
      {...menuTrigger(id)}
      type="button"
      onClick={() => (id === 'today' ? openDaily() : id === 'templates' ? onOpenTemplates() : navigate(`/w/${wsId}/${id}`))}
      disabled={id === 'today' && dailyBusy}
      aria-current={menuActive[id] ? 'page' : undefined}
      title={menuTitle[id]}
      className={`nd-side-row ${longPress}`}
    >
      <span className="nd-side-icon">{SIDEBAR_MENU_META[id].icon(16)}</span>
      <span className="min-w-0 flex-1 truncate">{t(SIDEBAR_MENU_META[id].label)}</span>
      {menuEnd[id]}
    </button>
  )

  return (
    <aside ref={asideRef} className="nd-bars flex h-full flex-col bg-side transition-colors duration-200">
      <div className="p-2">
        {workspaces.data && <WorkspaceSwitcher wsId={wsId} workspaces={workspaces.data} />}
        {/* restricted mode (docs/adr/2500-*): instance label and account expiry, nothing when not set */}
        <InstanceBadge placement="sidebar" />
        <AccountExpiry placement="sidebar" />
        <TrialBadge />
      </div>

      {/* What is done most, as in the workspace menu that opens over it */}
      {!guest && (
        <div className="@container px-2 pb-2">
          <div className={`grid gap-1.5 ${searchTile ? 'grid-cols-[minmax(0,1fr)_auto]' : ''}`}>
            <div ref={newMenuRef} className="nd-side-tile relative">
              <button
                type="button"
                onClick={newPage}
                disabled={createPage.isPending || newPagePending}
                title={withShortcut(t('sidebar.newPage'), 'app.newPage')}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-l-lg pl-3 text-left disabled:opacity-60"
              >
                {createPage.isPending || newPagePending ? <Spinner size={16} /> : <PlusIcon size={16} className="shrink-0 text-sub" />}
                <span className="truncate">{t('sidebar.newPage')}</span>
              </button>
              <button
                type="button"
                onClick={() => setNewMenuOpen((v) => !v)}
                disabled={createPage.isPending}
                aria-label={t('sidebar.newItemKind')}
                aria-expanded={newMenuOpen}
                title={t('sidebar.newItemKind')}
                className="nd-tap grid w-8 shrink-0 place-items-center rounded-r-lg text-sub disabled:opacity-60"
              >
                <ChevronDownIcon size={15} />
              </button>
          {newMenuOpen && (
            <div
              ref={newMenuPopRef}
              data-testid="sidebar-new-menu"
              style={{ maxHeight: newMenuPlace?.maxHeight, visibility: newMenuPlace ? 'visible' : 'hidden' }}
              className={`nd-pop nd-menu absolute left-0 z-40 w-48 overflow-y-auto whitespace-nowrap ${
                newMenuPlace?.up ? 'bottom-full mb-1 origin-bottom-left' : 'top-full mt-1 origin-top-left'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false)
                  newPage()
                }}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <FileTextIcon size={15} /> {t('palette.newDoc')}
                <MenuShortcut id="app.newPage" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false)
                  openNote()
                }}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <NotePlusIcon size={15} /> {t('quick.title')}
                <MenuShortcut id="app.quickNote" />
              </button>
              <button
                type="button"
                onClick={newFolder}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <FolderPlusIcon size={15} /> {t('palette.newFolder')}
              </button>
              <button
                type="button"
                onClick={newDatabase}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <DatabaseIcon size={15} /> {t('palette.newDatabase')}
              </button>
              <button
                type="button"
                onClick={newCanvas}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <CanvasIcon size={15} /> {t('palette.newCanvas')}
              </button>
              <div role="separator" className="nd-menu-sep" />
              <button
                type="button"
                onClick={() => {
                  setNewMenuOpen(false)
                  onOpenTemplates()
                }}
                className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-ink hover:bg-hover"
              >
                <TemplateIcon size={15} /> {t('sidebar.fromTemplate')}
              </button>
            </div>
          )}
            </div>
            {searchTile && (
              <button
                type="button"
                data-sidebar-menu="search"
                {...menuTrigger('search')}
                onClick={onOpenSearch}
                title={withShortcut(t('common.search'), 'app.search')}
                className={`nd-side-tile gap-2 px-3 ${longPress}`}
              >
                <SearchIcon size={16} className="shrink-0 text-sub" />
                <span className="@max-[13rem]:sr-only">{t('common.search')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Top menus: order and visibility follow the person's saved choice (docs/adr/1020-*). Right-click
          or long-press a menu to hide it; Settings → Sidebar brings it back. */}
      {guest && (
        <p className="mx-2 mb-1 rounded-lg bg-hover px-3 py-2 text-xs leading-relaxed text-ink" data-testid="guest-note">
          {t('guest.workspaceNote')}
        </p>
      )}
      {!guest && visibleMenus.length > 0 && (
        <div ref={menusRef} className="px-2" data-testid="sidebar-menus">
          {menusOpen ? (
            <>
              <div
                ref={menusBoxRef}
                data-testid="sidebar-menus-open"
                onScroll={openScrolls ? updateOutOfView : undefined}
                className={openScrolls ? 'overflow-y-auto overscroll-contain' : undefined}
                style={openScrolls ? { maxHeight: openLayout!.maxHeight! } : undefined}
              >
                {visibleMenus.map(menuButton)}
              </div>
              {openScrolls && (
                // Height = MENUS_MORE_BELOW_ROW (h-6), which expandedMenusLayout keeps free for it.
                <button
                  type="button"
                  data-testid="sidebar-menus-below"
                  onClick={scrollOpenMenus}
                  className={`flex h-6 w-full items-center gap-2 rounded-md pl-[0.9375rem] pr-2 text-xs transition-colors duration-150 hover:bg-hover hover:text-ink ${
                    hiddenOpenMenus.some((id) => menuActive[id]) ? 'font-medium text-ink' : 'text-sub'
                  }`}
                >
                  <span className="nd-side-icon">
                    <ChevronDownIcon size={12} className={outOfView.below > 0 ? undefined : 'rotate-180'} />
                  </span>
                  <span className="flex-1 text-left">
                    {outOfView.below > 0
                      ? t('sidebar.menusBelow', { count: outOfView.below })
                      : t('sidebar.menusAbove', { count: outOfView.above })}
                  </span>
                  {hiddenOpenMenus.some((id) => menuBadge[id]) && <span className="h-2 w-2 rounded-full bg-red-500" />}
                </button>
              )}
            </>
          ) : (
            visibleMenus.slice(0, shownMenus).map(menuButton)
          )}
          {folding && (
            <button
              type="button"
              data-testid="sidebar-menus-more"
              aria-expanded={menusExpanded}
              onClick={toggleMenusExpanded}
              title={t('sidebar.moreMenusTitle')}
              className={`nd-side-row bg-transparent! hover:bg-hover! ${
                !menusExpanded && foldedMenus.some((id) => menuActive[id]) ? 'font-medium' : 'text-sub'
              }`}
            >
              <span className="nd-side-icon">
                <MoreHorizontalIcon size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate">
                {menusExpanded ? t('sidebar.lessMenus') : t('sidebar.moreMenus', { count: foldedMenus.length })}
              </span>
              {!menusExpanded && foldedMenus.some((id) => menuBadge[id]) && (
                <span data-testid="sidebar-menus-more-badge" className="h-2 w-2 rounded-full bg-red-500" />
              )}
            </button>
          )}
        </div>
      )}
      {menuCtx && isSidebarMenuId(menuCtx.id) && (
        <SidebarMenuPopup
          ctx={menuCtx}
          label={t(SIDEBAR_MENU_META[menuCtx.id].label)}
          onHide={() => hideMenu(menuCtx.id as SidebarMenuId)}
          onCustomize={() => navigate(`/w/${wsId}/settings#sidebar`)}
          onClose={closeMenuCtx}
        />
      )}

      <nav ref={navRef} className="nd-over-foot nd-scroll min-h-0 flex-1 px-2 pb-2" style={{ minHeight: navMin || undefined }} data-testid="sidebar-tree">
        <TitleHints rootRef={navRef} />
        {/* Favorites — above the Shared/Private sections. Hidden when empty. */}
        {(bookmarks.data?.length ?? 0) > 0 && (
          <div className="flex flex-col">
            <button type="button" onClick={toggleFav} aria-expanded={!favCollapsed} className="nd-side-head hover:text-ink">
              <span className="nd-tree-fold">
                <ChevronRightIcon size={12} className="nd-chevron" data-open={!favCollapsed} />
              </span>
              <span className="truncate">{t('sidebar.favorites')}</span>
            </button>
            {!favCollapsed && (
              <div className="nd-enter">
                {bookmarks.data!.map((b) => {
                  const active = location.pathname === `/w/${wsId}/p/${b.pageId}`
                  return (
                    <button
                      key={b.pageId}
                      type="button"
                      onClick={() => navigate(`/w/${wsId}/p/${b.pageId}`)}
                      aria-current={active ? 'page' : undefined}
                      data-page
                      className="nd-side-row"
                    >
                      <span className="nd-side-icon text-[15px] leading-none">
                        <PageIconGlyph page={b} size={15} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-left" data-full-title={b.title || t('common.untitled')}>
                        {b.title || t('common.untitled')}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {pages.isLoading ? (
          <div className="flex justify-center py-4">
            <Spinner size={18} />
          </div>
        ) : (
          <>
            <AiRequestsNotice wsId={wsId} guest={guest} />
            <PageTree wsId={wsId} pages={pages.data ?? []} onNewPage={newPageInScope} guest={guest} />
          </>
        )}
      </nav>

      {!compactFooter && <OnboardingSidebarEntry wsId={wsId} fit={layout?.card ?? null} onSize={setCardSize} />}
      {compactFooter ? (
        // Short sidebar (a tablet in landscape with the browser's bars, an in-app browser): the footer is
        // one row of icons so the page tree keeps its room (docs/adr/1640-*).
        <div className="nd-side-foot flex flex-wrap items-center justify-between gap-0.5 py-1!" data-testid="sidebar-footer-compact">
          {!guest && (
            <button
              type="button"
              onClick={() => setTrashOpen(true)}
              title={t('sidebar.trash')}
              aria-label={t('sidebar.trash')}
              className={footerIcon}
            >
              <TrashIcon size={16} />
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/w/${wsId}/settings`)}
            aria-current={settingsActive ? 'page' : undefined}
            title={withShortcut(t('common.settings'), 'app.settings')}
            aria-label={t('common.settings')}
            className={`${footerIcon} ${settingsActive ? 'bg-active text-ink' : ''}`}
          >
            <SettingsIcon size={16} />
          </button>
          <AccountMenu wsId={wsId} guest={guest} onOpenHelp={onOpenHelp} compact />
        </div>
      ) : (
        // Trash and settings; what is needed less often opens from the name (AccountMenu)
        <div className="nd-side-foot">
          {!guest && (
            <button type="button" onClick={() => setTrashOpen(true)} className="nd-side-row">
              <span className="nd-side-icon">
                <TrashIcon size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate">{t('sidebar.trash')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate(`/w/${wsId}/settings`)}
            aria-current={settingsActive ? 'page' : undefined}
            className="nd-side-row"
          >
            <span className="nd-side-icon">
              <SettingsIcon size={16} />
            </span>
            <span className="min-w-0 flex-1 truncate">{t('common.settings')}</span>
            <MenuShortcut id="app.settings" />
          </button>
          <AccountMenu wsId={wsId} guest={guest} onOpenHelp={onOpenHelp} />
          {/* the operator's terms and contact stay in sight (docs/adr/2593-*) */}
          <LegalSidebarLinks />
        </div>
      )}

      {!guest && <TrashModal open={trashOpen} onClose={() => setTrashOpen(false)} wsId={wsId} />}
    </aside>
  )
}
