import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PageMetaDTO } from '@inkling/shared'
import { useT } from '../i18n'
import { MenuShortcut, ariaKeys } from './MenuShortcut'
import {
  AgentIcon,
  CanvasIcon,
  ChevronDownIcon,
  CopyIcon,
  DatabaseIcon,
  DividerIcon,
  DownloadIcon,
  EditIcon,
  FolderPlusIcon,
  LinkIcon,
  LockIcon,
  MoveIcon,
  PinIcon,
  PlusIcon,
  SortTitleIcon,
  TemplateIcon,
  TrashIcon,
  UploadIcon,
  WidthIcon,
} from './Icons'

type RowMenuProps = {
  page: PageMetaDTO
  isFolder: boolean
  isBookmarked: boolean
  onToggleBookmark: () => void
  onRename: () => void
  onAddChild: (kind: 'doc' | 'folder' | 'collection') => void
  onMove: () => void
  onDuplicate: () => void
  onSaveTemplate: () => void
  onExpandCanvas: () => void
  onToggleFullWidth: () => void
  onExport: (format: 'md' | 'canvas' | 'zip') => void
  onNotion: () => void
  /** Share to web (doc/collection/folder, shared section only). Item hidden when absent. */
  onShare?: () => void
  /** Edit lock / agent instructions dialog (shared pages). Item hidden when absent. */
  onLock?: () => void
  onDelete: () => void
  onClose: () => void
  /** Pin / unpin for the whole workspace (docs/adr/2590-*). Item hidden when absent. */
  onTogglePin?: () => void
  /** Sort this page's subpages by title (docs/adr/2591-*). Item hidden when absent. */
  onToggleChildSort?: () => void
  /** Owners and admins: agents' new pages go under this page (docs/adr/2592-*). Item hidden when absent. */
  onToggleAgentDefault?: () => void
  /**
   * Divider above this row (docs/adr/2598-*): add (no divider yet) or rename/remove (there is one).
   * Items hidden when absent.
   */
  onDividerAdd?: () => void
  onDividerRename?: () => void
  onDividerRemove?: () => void
  /** This page is where agents' new pages go. */
  isAgentDefault?: boolean
  /**
   * Guest of the workspace (docs/adr/1252-*): only what the server lets a guest do on a page —
   * rename, add a subpage or folder (on pages they can edit) and full width.
   */
  guest?: boolean
}

// Action menu items for a tree row (shared). The ⋯ dropdown and the right-click context menu use the same items.
// Positioning/motion belong to the wrapper (panel div); this only renders the list of buttons.
// The everyday items show at once; the occasional ones open in place behind "More", as in the page's ⋯ menu.
// Delete moves to trash immediately, without confirmation, plus an undo toast (onDelete). The caller closes the menu via onClose.
export function PageRowMenu({
  page,
  isFolder,
  isBookmarked,
  onToggleBookmark,
  onRename,
  onAddChild,
  onMove,
  onDuplicate,
  onSaveTemplate,
  onExpandCanvas,
  onToggleFullWidth,
  onExport,
  onNotion,
  onShare,
  onLock,
  onDelete,
  onClose,
  onTogglePin,
  onToggleChildSort,
  onToggleAgentDefault,
  onDividerAdd,
  onDividerRename,
  onDividerRemove,
  isAgentDefault = false,
  guest = false,
}: RowMenuProps) {
  const t = useT()
  const [moreOpen, setMoreOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  // The arrow keys work as soon as it is open, with no item marked yet; the focus goes back when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const list = listRef.current
    // next frame: the wrapper is still being placed and a hidden box cannot take the focus
    const id = requestAnimationFrame(() => list?.focus({ preventScroll: true }))
    return () => {
      cancelAnimationFrame(id)
      const now = document.activeElement
      if ((!now || now === document.body || list?.contains(now)) && before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // the menu is a portal of its row: without this the tree would move, open or delete the row as well
    if (e.key !== 'Escape' && !e.metaKey && !e.ctrlKey) e.stopPropagation()
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowRight' && items[at]?.hasAttribute('data-more')) setMoreOpen(true)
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

  // Same look as the page's ⋯ menu (PageHeaderMenu)
  const row =
    'flex min-h-11 w-full items-center gap-2.5 px-3 text-left text-sm transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none sm:min-h-9'
  const stateText = <span className="shrink-0 pl-2 text-xs font-medium text-accent">{t('page.menuOn')}</span>
  const item = (it: RowMenuItem) => (
    <button
      key={it.label}
      type="button"
      role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
      aria-checked={it.checked}
      aria-keyshortcuts={it.shortcut ? ariaKeys(it.shortcut) : undefined}
      onClick={() => {
        onClose()
        it.onSelect()
      }}
      className={`${row} ${it.danger ? 'text-red-600' : 'text-ink'}`}
    >
      <span className={`flex w-5 shrink-0 justify-center ${it.danger ? '' : it.checked ? 'text-accent' : 'text-sub'}`}>{it.icon}</span>
      <span className="min-w-0 flex-1 truncate">{it.label}</span>
      {it.checked && stateText}
      {it.shortcut && <MenuShortcut id={it.shortcut} className="max-sm:hidden" />}
    </button>
  )

  const { main, more, last } = rowMenuItems({
    page,
    isFolder,
    isBookmarked,
    isAgentDefault,
    guest,
    t,
    act: {
      onToggleBookmark,
      onRename,
      onAddChild,
      onMove,
      onDuplicate,
      onSaveTemplate,
      onExpandCanvas,
      onToggleFullWidth,
      onExport,
      onNotion,
      onShare,
      onLock,
      onDelete,
      onTogglePin,
      onToggleChildSort,
      onToggleAgentDefault,
      onDividerAdd,
      onDividerRename,
      onDividerRemove,
    },
  })

  return (
    <div ref={listRef} role="menu" aria-label={t('tree.menu')} tabIndex={-1} onKeyDown={onKeyDown} className="outline-none">
      <div role="group">{main.map(item)}</div>
      {more.length > 0 && (
        <div role="group" className="mt-1 border-t border-line pt-1">
          <button
            type="button"
            role="menuitem"
            aria-expanded={moreOpen}
            data-more
            data-testid="row-more-tools"
            onClick={() => setMoreOpen((v) => !v)}
            className={`${row} text-ink`}
          >
            <span className="flex w-5 shrink-0 justify-center text-sub">
              <span className={`flex transition-transform duration-150 ${moreOpen ? '' : '-rotate-90'}`}>
                <ChevronDownIcon size={16} />
              </span>
            </span>
            <span className="min-w-0 flex-1 truncate">{t('page.moreTools')}</span>
            {!moreOpen && more.some((it) => it.checked) && stateText}
          </button>
          {moreOpen && more.map(item)}
        </div>
      )}
      {last.length > 0 && (
        <div role="group" className="mt-1 border-t border-line pt-1">
          {last.map(item)}
        </div>
      )}
    </div>
  )
}

type RowMenuItem = {
  label: string
  icon: ReactNode
  /** a state that can be on: said at the end of the item */
  checked?: boolean
  shortcut?: string
  danger?: boolean
  onSelect: () => void
}

type Actions = Omit<RowMenuProps, 'page' | 'isFolder' | 'isBookmarked' | 'isAgentDefault' | 'guest' | 'onClose'>

/** What the menu of a row offers: the everyday items, what "More" holds, and delete at the very end. */
function rowMenuItems({
  page,
  isFolder,
  isBookmarked,
  isAgentDefault,
  guest,
  t,
  act,
}: {
  page: PageMetaDTO
  isFolder: boolean
  isBookmarked: boolean
  isAgentDefault: boolean
  guest: boolean
  t: ReturnType<typeof useT>
  act: Actions
}): { main: RowMenuItem[]; more: RowMenuItem[]; last: RowMenuItem[] } {
  const rename = { label: t('common.rename'), icon: <EditIcon size={15} />, onSelect: act.onRename }
  const subpage = { label: t('rowMenu.subpage'), icon: <PlusIcon size={15} />, onSelect: () => act.onAddChild('doc') }
  const subfolder = { label: t('rowMenu.subfolder'), icon: <FolderPlusIcon size={15} />, onSelect: () => act.onAddChild('folder') }
  const fullWidth: RowMenuItem[] =
    page.kind === 'doc' || page.kind === 'collection'
      ? [{ label: t('rowMenu.fullWidth'), icon: <WidthIcon size={15} />, checked: !!page.fullWidth, onSelect: act.onToggleFullWidth }]
      : []
  // four items at most: nothing to fold away
  if (guest) return { main: [rename, subpage, subfolder, ...fullWidth], more: [], last: [] }

  const isDoc = page.kind === 'doc'
  const shared = page.scope !== 'private'
  const main: RowMenuItem[] = [
    {
      label: isBookmarked ? t('rowMenu.removeFavorite') : t('rowMenu.addFavorite'),
      icon: <span className={`text-[15px] leading-none ${isBookmarked ? 'text-amber-500' : ''}`}>{isBookmarked ? '★' : '☆'}</span>,
      onSelect: act.onToggleBookmark,
    },
    { ...rename, shortcut: 'tree.rename' },
    subpage,
    { label: t('rowMenu.moveTo'), icon: <MoveIcon size={15} />, onSelect: act.onMove },
    { label: t('common.duplicate'), icon: <CopyIcon size={15} />, onSelect: act.onDuplicate },
  ]
  if (act.onShare && shared && (isDoc || page.kind === 'collection' || page.kind === 'folder'))
    main.push({ label: t('rowMenu.shareToWeb'), icon: <LinkIcon size={15} />, onSelect: act.onShare })

  const more: RowMenuItem[] = []
  if (act.onTogglePin) more.push({ label: page.pinned ? t('rowMenu.unpin') : t('rowMenu.pin'), icon: <PinIcon size={15} />, onSelect: act.onTogglePin })
  if (page.dividerBefore) {
    if (act.onDividerRename && act.onDividerRemove)
      more.push(
        { label: t('rowMenu.dividerRename'), icon: <DividerIcon size={15} />, onSelect: act.onDividerRename },
        { label: t('rowMenu.dividerRemove'), icon: <DividerIcon size={15} />, onSelect: act.onDividerRemove },
      )
  } else if (act.onDividerAdd) more.push({ label: t('rowMenu.dividerAdd'), icon: <DividerIcon size={15} />, onSelect: act.onDividerAdd })
  more.push(subfolder, { label: t('rowMenu.subdatabase'), icon: <DatabaseIcon size={15} />, onSelect: () => act.onAddChild('collection') })
  if (act.onToggleChildSort && page.kind !== 'collection')
    more.push({ label: t('rowMenu.sortByTitle'), icon: <SortTitleIcon size={15} />, checked: page.childSort === 'title', onSelect: act.onToggleChildSort })
  if (isDoc) more.push({ label: t('rowMenu.saveAsTemplate'), icon: <TemplateIcon size={15} />, onSelect: act.onSaveTemplate })
  if (!isFolder)
    more.push(
      page.kind === 'canvas'
        ? { label: t('rowMenu.exportCanvas'), icon: <DownloadIcon size={15} />, onSelect: () => act.onExport('canvas') }
        : { label: t('rowMenu.exportMd'), icon: <DownloadIcon size={15} />, onSelect: () => act.onExport('md') },
    )
  more.push({ label: t('rowMenu.exportZip'), icon: <DownloadIcon size={15} />, onSelect: () => act.onExport('zip') })
  if (act.onLock && shared)
    more.push({ label: t('rowMenu.editLock'), icon: <LockIcon size={15} />, checked: !!page.editLocked, onSelect: act.onLock })
  // rarely used: at the very end
  if (act.onToggleAgentDefault && shared && page.kind !== 'collection')
    more.push({ label: t('rowMenu.agentDefault'), icon: <AgentIcon size={15} />, checked: isAgentDefault, onSelect: act.onToggleAgentDefault })
  if (isDoc) more.push({ label: t('rowMenu.expandToCanvas'), icon: <CanvasIcon size={15} />, onSelect: act.onExpandCanvas })
  more.push(...fullWidth)
  if (isDoc || page.kind === 'collection')
    more.push({ label: t('rowMenu.sendToNotion'), icon: <UploadIcon size={15} />, onSelect: act.onNotion })

  return {
    main,
    more,
    last: [{ label: t('common.delete'), icon: <TrashIcon size={15} />, shortcut: 'tree.delete', danger: true, onSelect: act.onDelete }],
  }
}
