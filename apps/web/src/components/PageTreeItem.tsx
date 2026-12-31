import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { useDraggable, useDroppable, type DraggableSyntheticListeners } from '@dnd-kit/core'
import { ApiError, useCreatePage, useUpdatePage } from '../api'
import { toast } from '../lib/toast'
import { aiMarksShown, type PageAiMark, type PageMetaDTO } from '@inkling/shared'
import { useRemoveDivider, useSetDivider } from '../sidebarOrderApi'
import { t } from '../i18n'
import { PageIconGlyph } from './PageIconGlyph'
import { type TreeNode, useTreeNav, useTreeRow } from './PageTree'
import { useTreeRowDrag } from './dnd/AppDnd'
import { EmojiPicker } from './EmojiPicker'
import { MENU_BOX, MenuList } from './MenuList'
import { AiSign, DividerGap, TreeDivider } from './TreeDivider'
import { usePageMenu } from './usePageMenu'
import { useIsGuest } from '../lib/useGuest'
import {
  ChevronRightIcon,
  MoreHorizontalIcon,
  PinIcon,
  PlusIcon,
  TrashIcon,
  GlobeIcon,
  LockIcon,
  UsersIcon,
} from './Icons'
import { outbox } from '../lib/offline/runtime'
import { isMod } from '../lib/platform'
import { usePresence } from '../lib/motion'
import { openNewDatabase } from '../lib/newDatabase'

/** A menu that grows (a submenu in its place on a phone) moves up as far as it must to stay on screen. */
function keepOnScreen(el: HTMLElement, move: Dispatch<SetStateAction<{ left: number; top: number } | null>>): () => void {
  const ro = new ResizeObserver(() =>
    move((p) => {
      if (!p) return p
      const top = Math.max(8, Math.min(p.top, window.innerHeight - el.offsetHeight - 8))
      return top === p.top ? p : { ...p, top }
    }),
  )
  ro.observe(el)
  return () => ro.disconnect()
}

/**
 * Makes a row draggable and a place to drop on, and draws nothing. dnd-kit's hooks read a context that changes
 * whenever a drag starts, ends or comes over another row, for every row of the tree; here that reaches these few
 * hooks instead of the row (docs/PERFORMANCE.md, 0.47.1). Rendered after the row, so its element is there.
 */
const RowDnd = memo(function RowDnd({
  page,
  multi,
  disabled,
  rowRef,
  listenersRef,
}: {
  page: PageMetaDTO
  multi: Set<string> | null
  disabled: boolean
  rowRef: RefObject<HTMLDivElement | null>
  listenersRef: RefObject<DraggableSyntheticListeners>
}) {
  // data.page — AppDnd's cross-boundary drop handler gets the target page meta from it.
  // data.ids — a row in the multi-selection drags the whole selection along (otherwise just itself).
  const { setNodeRef: setDragRef, listeners } = useDraggable({
    id: page.id,
    data: { page, ids: multi ? [...multi] : [page.id] },
    disabled,
  })
  const { setNodeRef: setDropRef } = useDroppable({ id: page.id })
  useLayoutEffect(() => {
    listenersRef.current = listeners
  }, [listenersRef, listeners])
  useLayoutEffect(() => {
    setDragRef(rowRef.current)
    setDropRef(rowRef.current)
    return () => {
      setDragRef(null)
      setDropRef(null)
    }
  }, [rowRef, setDragRef, setDropRef])
  return null
})

// Memoized: a row re-renders only when its node (structurally shared — PageTree.buildTreeShared)
// or its own flags (useTreeRow) change (docs/adr/0708-*).
export const PageTreeItem = memo(function PageTreeItem({
  node,
  aiMark,
  depth,
  wsId,
  toggleExpanded,
  expand,
}: {
  node: TreeNode
  /** what AI connections may do here, where the line above does not say it already (docs/adr/2767-*) */
  aiMark?: PageAiMark
  depth: number
  wsId: string
  toggleExpanded: (id: string) => void
  expand: (id: string) => void
}) {
  const nav = useTreeNav()
  const navigate = nav.navigate
  const page = node.page
  const isFolder = page.kind === 'folder'
  const hasChildren = node.children.length > 0
  const { isOpen, isActive, isSelected, renaming, isWebShared, multi } = useTreeRow(nav.store, page.id)
  const kids = usePresence(isOpen && hasChildren)
  const kidMarks = useMemo(() => aiMarksShown(node.children.map((c) => c.page)), [node.children])
  // While the list closes it shows the elements of its last open render: a collapse changes props every
  // row receives (expand state), and re-rendering hundreds of rows only to fade them out cost ~25 ms.
  const lastKids = useRef<ReactNode>(null)
  const kidsList: ReactNode = kids.leaving
    ? lastKids.current
    : (lastKids.current = kids.mounted
        ? node.children.map((child) => (
            <PageTreeItem
              key={child.page.id}
              node={child}
              aiMark={kidMarks.get(child.page.id)}
              depth={depth + 1}
              wsId={wsId}
              toggleExpanded={toggleExpanded}
              expand={expand}
            />
          ))
        : null)
  // Row included in a multi-selection (2+) — a highlight color distinct from the open page (bg-active).
  const inMulti = multi !== null

  const createPage = useCreatePage(wsId)
  // Guest of this workspace (docs/adr/1252-*): the row menu keeps only what a guest may do.
  const guest = useIsGuest(wsId)
  const updatePage = useUpdatePage(wsId)
  const failed = (err: unknown) => toast({ message: err instanceof ApiError ? err.message : t('tree.orderFailed') })
  // Divider above this row (docs/adr/2598-*): a page attribute, so it follows the page wherever it goes.
  const setDivider = useSetDivider(wsId)
  const removeDivider = useRemoveDivider(wsId)
  const [dividerEdit, setDividerEdit] = useState<null | 'add' | 'rename'>(null)
  const dividerEditRef = useRef<null | 'add' | 'rename'>(null)
  const [dividerDraft, setDividerDraft] = useState('')
  const dividerInputRef = useRef<HTMLInputElement>(null)
  const openDividerEdit = (mode: 'add' | 'rename') => {
    setDividerDraft(mode === 'rename' ? (page.dividerLabel ?? '') : '')
    dividerEditRef.current = mode
    setDividerEdit(mode)
  }
  // the field opens focused with the old label selected, so typing replaces it
  useEffect(() => {
    if (dividerEdit) dividerInputRef.current?.select()
  }, [dividerEdit])
  const closeDividerEdit = () => {
    dividerEditRef.current = null
    setDividerEdit(null)
  }
  // Enter and blur save (an empty label is a plain line), Escape leaves everything as it was.
  const saveDivider = () => {
    if (!dividerEditRef.current) return
    closeDividerEdit()
    const label = dividerDraft.trim()
    if (page.dividerBefore && label === (page.dividerLabel ?? '')) return
    setDivider.mutate({ id: page.id, on: true, label: label || null }, { onError: failed })
  }

  const [menuOpen, setMenuOpen] = useState(false)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const [name, setName] = useState(page.title)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; divider?: boolean } | null>(null)
  const [ctxPos, setCtxPos] = useState<{ left: number; top: number } | null>(null)
  // The ⋯ dropdown is also portaled to body with fixed positioning so the sidebar overflow does not clip it.
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  // Exit fades (docs/adr/1281-*): menus and the child list stay mounted for a short exit after closing.
  const menuPresence = usePresence(menuOpen)
  const ctxPresence = usePresence(ctxMenu !== null)
  const lastCtx = useRef(ctxMenu)
  if (ctxMenu) lastCtx.current = ctxMenu
  const menuRef = useRef<HTMLDivElement>(null)
  const menuBtnRef = useRef<HTMLButtonElement>(null)
  const menuPopRef = useRef<HTMLDivElement>(null)
  const ctxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const iconBtnRef = useRef<HTMLButtonElement>(null)

  // dnd: what a drag shows on this row; the row takes part in it through RowDnd
  const overHere = useTreeRowDrag(page.id)
  const isDragging = overHere === 'dragged'
  const dragListeners = useRef<DraggableSyntheticListeners>(undefined)

  useEffect(() => {
    if (renaming) {
      setName(page.title)
      requestAnimationFrame(() => inputRef.current?.select())
    }
  }, [renaming, page.title])

  // auto-reveal: scroll the active row into view
  useEffect(() => {
    if (isActive) rowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [isActive])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      // Close only when the click is outside both the button and the popup (portaled to body).
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        menuPopRef.current &&
        !menuPopRef.current.contains(target)
      ) {
        setMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setMenuOpen(false)
    }
    const id = window.setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [menuOpen])

  // Place the dropdown on screen relative to the ⋯ button (right-aligned, corrected before paint).
  useLayoutEffect(() => {
    // Closed: keep the last position, the menu fades out where it was.
    if (!menuOpen) return
    const btn = menuBtnRef.current
    const el = menuPopRef.current
    if (!btn || !el) return
    const r = btn.getBoundingClientRect()
    const w = el.offsetWidth || 192
    const h = el.offsetHeight
    const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))
    let top = r.bottom + 4
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4)
    setMenuPos({ left, top })
    return keepOnScreen(el, setMenuPos)
  }, [menuOpen])

  // Context menu: keep it on screen (position corrected before paint in useLayoutEffect).
  useLayoutEffect(() => {
    if (!ctxMenu) return
    const el = ctxRef.current
    const w = el?.offsetWidth ?? 192
    const h = el?.offsetHeight ?? 300
    const left = Math.max(8, Math.min(ctxMenu.x, window.innerWidth - w - 8))
    const top = Math.max(8, Math.min(ctxMenu.y, window.innerHeight - h - 8))
    setCtxPos({ left, top })
    return el ? keepOnScreen(el, setCtxPos) : undefined
  }, [ctxMenu])

  // Context menu: close on outside click/Esc.
  useEffect(() => {
    if (!ctxMenu) return
    const onDown = (e: MouseEvent) => {
      if (ctxRef.current && !ctxRef.current.contains(e.target as Node)) setCtxMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setCtxMenu(null)
    }
    const id = window.setTimeout(() => document.addEventListener('mousedown', onDown), 0)
    document.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [ctxMenu])

  const saveRename = () => {
    const trimmed = name.trim()
    nav.setRenamingId(null)
    if (trimmed !== page.title) {
      updatePage.mutate({ id: page.id, input: { title: trimmed } })
    }
  }

  const addChild = (kind: 'doc' | 'folder' | 'collection') => {
    // nothing is made until the start screen's button is pressed (docs/adr/2671-*)
    if (kind === 'collection') {
      openNewDatabase({
        wsId,
        parentId: page.id,
        onCreated: (created) => {
          expand(page.id)
          navigate(`/w/${wsId}/p/${created.id}`)
        },
      })
      return
    }
    createPage.mutate(
      { workspaceId: wsId, parentId: page.id, kind },
      {
        onSuccess: (created) => {
          expand(page.id)
          if (kind !== 'folder') navigate(`/w/${wsId}/p/${created.id}`)
        },
      },
    )
  }

  const onTitleClick = () => {
    nav.select(page.id)
    if (isFolder) toggleExpanded(page.id)
    else navigate(`/w/${wsId}/p/${page.id}`)
  }

  // The ⋯ dropdown and the right-click menu show the same list, and so does the ⋯ over the open page.
  const menu = usePageMenu({
    wsId,
    page,
    place: 'row',
    expand,
    navigate,
    onRename: () => nav.setRenamingId(page.id),
    onAddChild: addChild,
    onDelete: () => nav.deleteNode(node),
    onDivider: {
      add: () => openDividerEdit('add'),
      rename: () => openDividerEdit('rename'),
      remove: () => removeDivider.mutate(page),
    },
  })

  const rowState = overHere === 'child'
    ? 'bg-accent-soft ring-1 ring-inset ring-accent'
    : inMulti
      ? 'bg-accent/15'
      : isActive
        ? 'bg-active font-medium'
        : ''

  return (
    <div>
      {(page.dividerBefore || dividerEdit) && (
        <TreeDivider
          page={page}
          depth={depth}
          fixed={guest || !!dividerEdit}
          onRename={() => openDividerEdit('rename')}
          onMenu={(at) => {
            setMenuOpen(false)
            setCtxMenu({ ...at, divider: true })
          }}
        >
          {dividerEdit && (
            <input
              ref={dividerInputRef}
              value={dividerDraft}
              autoFocus
              maxLength={40}
              placeholder={t('tree.dividerPlaceholder')}
              aria-label={t('tree.dividerPlaceholder')}
              onChange={(e) => setDividerDraft(e.target.value)}
              onBlur={saveDivider}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  e.stopPropagation()
                  saveDivider()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  closeDividerEdit()
                }
              }}
              className="mb-0.5 block w-full min-w-0 rounded border border-accent bg-app px-1 text-xs leading-4 text-ink placeholder:text-sub focus-visible:outline-none"
            />
          )}
        </TreeDivider>
      )}
      <div
        ref={rowRef}
        data-row-id={page.id}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? isOpen : undefined}
        // The two sensors of AppDnd start here (mouse and pen, touch); undefined while the row cannot be dragged.
        // ⚠️ Both calls must stay: without them drags never start (2026-09-23 regression).
        onTouchStart={(e) => dragListeners.current?.onTouchStart?.(e)}
        onMouseDown={(e) => {
          // Prevent the browser's text range selection on Shift+click.
          if (e.shiftKey) e.preventDefault()
          dragListeners.current?.onMouseDown?.(e)
        }}
        onClickCapture={(e) => {
          // ⌘/Ctrl+click = toggle, Shift+click = range. Both only select, without navigating (opening a page/expanding a folder).
          if (isMod(e) || e.shiftKey) {
            e.preventDefault()
            e.stopPropagation()
            if (e.shiftKey) nav.selectRange(page.id)
            else nav.toggleSelect(page.id)
            return
          }
          nav.select(page.id)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          // Right-clicking a row inside the multi-selection keeps the selection (bulk menu); otherwise select just that row.
          if (!inMulti) nav.select(page.id)
          setMenuOpen(false)
          setCtxMenu({ x: e.clientX, y: e.clientY })
        }}
        data-on={isActive || inMulti || overHere === 'child' || undefined}
        className={`nd-tree-row pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] ${rowState} ${
          // the open page has its background; the ring is for a row the arrow keys are on
          isSelected && !isActive && overHere !== 'child' ? 'ring-2 ring-inset ring-accent/50' : ''
        } ${isDragging ? 'opacity-40' : ''}`}
        style={{ paddingLeft: depth * 14 }}
      >
        {!guest && !page.dividerBefore && !dividerEdit && !renaming && (
          <DividerGap depth={depth} onAdd={() => openDividerEdit('add')} onMiss={onTitleClick} />
        )}
        {overHere === 'before' && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5 rounded bg-accent transition-all duration-100" />
        )}
        {overHere === 'after' && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 rounded bg-accent transition-all duration-100" />
        )}

        {/* Collapse arrow */}
        <button
          type="button"
          onClick={() => hasChildren && toggleExpanded(page.id)}
          className={`nd-tree-fold ${hasChildren ? 'hover:text-ink' : 'invisible'}`}
          aria-label={isOpen ? t('tree.collapse') : t('tree.expand')}
          tabIndex={hasChildren ? 0 : -1}
        >
          <span className="nd-chevron flex" data-open={isOpen}>
            <ChevronRightIcon size={13} />
          </span>
        </button>

        <button
          ref={iconBtnRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            setEmojiOpen((v) => !v)
          }}
          aria-label={t('tree.changeIcon')}
          title={t('tree.changeIcon')}
          className="nd-side-icon h-5 rounded text-[15px] leading-none hover:bg-hover"
        >
          <PageIconGlyph page={page} size={15} />
        </button>

        {renaming ? (
          <input
            ref={inputRef}
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onBlur={saveRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                saveRename()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                nav.setRenamingId(null)
              }
            }}
            className="my-0.5 ml-2 min-w-0 flex-1 rounded border border-accent bg-app px-1 py-0.5 text-sm text-ink focus-visible:outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={onTitleClick}
            className="ml-2 flex min-w-0 flex-1 items-center gap-1 self-stretch text-left"
          >
            {outbox.unmade(page.id) && (
              <span role="img" aria-label={t('offline.onlyHere')} title={t('offline.onlyHere')} className="mr-0.5 size-1.5 shrink-0 rounded-full bg-amber-500" />
            )}
            {/* what the page is stands beside the title, not at the end of it: a long title is cut, the signs stay */}
            <span className="min-w-0 truncate" data-full-title={page.title || t('common.untitled')}>
              {page.title || t('common.untitled')}
            </span>
            {isWebShared && <GlobeIcon size={12} aria-label={t('tree.sharedToWeb')} className="shrink-0 text-sub" />}
            {page.editLocked && <LockIcon size={12} aria-label={t('tree.editLocked')} className="shrink-0 text-sub" />}
            {page.limitedTo && (
              <UsersIcon
                size={12}
                aria-label={page.limitedTo.length ? t('roles.onlyThese', { roles: page.limitedTo.join(', ') }) : t('roles.onlySome')}
                className="shrink-0 text-sub"
              />
            )}
            {aiMark && <AiSign mark={aiMark} />}
            {page.pinned && <PinIcon size={12} aria-label={t('tree.pinned')} className="shrink-0 text-sub" />}
          </button>
        )}

        {/* Hover actions */}
        {!renaming && (
          <div className="nd-tree-tools">
            <button
              type="button"
              onClick={() => addChild('doc')}
              aria-label={t('tree.addSubpage')}
              title={t('tree.addSubpage')}
              className="flex h-6 w-6 items-center justify-center rounded hover:bg-hover hover:text-ink pointer-coarse:h-11 pointer-coarse:w-10"
            >
              <PlusIcon size={15} />
            </button>
            <div ref={menuRef} className="relative">
              <button
                ref={menuBtnRef}
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label={t('tree.menu')}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={t('tree.menu')}
                className="flex h-6 w-6 items-center justify-center rounded hover:bg-hover hover:text-ink pointer-coarse:h-11 pointer-coarse:w-10"
              >
                <MoreHorizontalIcon size={15} />
              </button>

              {menuPresence.mounted &&
                createPortal(
                  <div
                    ref={menuPopRef}
                    // React events from a portal bubble up the component tree and reach the row's dnd-kit
                    // sensor (bug: moving over the menu turned the row translucent as if dragging). Block them.
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{
                      left: menuPos?.left ?? 0,
                      top: menuPos?.top ?? 0,
                      visibility: menuPos ? 'visible' : 'hidden',
                    }}
                    className={`nd-pop nd-menu fixed z-50 max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] origin-top-right ${MENU_BOX} ${menuPresence.leaving ? 'nd-out' : ''}`}
                  >
                    <MenuList groups={menu.groups()} label={t('tree.menu')} restoreFocus onClose={() => setMenuOpen(false)} />
                  </div>,
                  document.body,
                )}
            </div>
          </div>
        )}
      </div>
      {/* A guest cannot move pages (PATCH parentId/sortOrder is member-only, docs/adr/1252-*). */}
      <RowDnd page={page} multi={multi} disabled={renaming || guest} rowRef={rowRef} listenersRef={dragListeners} />

      {ctxPresence.mounted &&
        lastCtx.current &&
        createPortal(
          <div
            ref={ctxRef}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              left: ctxPos?.left ?? lastCtx.current.x,
              top: ctxPos?.top ?? lastCtx.current.y,
              visibility: ctxPos ? 'visible' : 'hidden',
            }}
            className={`nd-pop nd-menu fixed z-50 max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] origin-top-left ${MENU_BOX} ${ctxPresence.leaving ? 'nd-out' : ''}`}
          >
            {inMulti && !guest && !lastCtx.current.divider ? (
              <>
                <div className="px-2 py-1 text-xs font-semibold text-sub">
                  {t('tree.selected', { count: multi?.size ?? 0 })}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCtxMenu(null)
                    nav.deleteSelected()
                  }}
                  className="nd-menu-row flex w-full items-center gap-2 py-1.5 text-left text-sm text-red-600 hover:bg-hover"
                >
                  <TrashIcon size={15} />
                  {t('tree.trashSelected', { count: multi?.size ?? 0 })}
                </button>
              </>
            ) : (
              <MenuList
                groups={lastCtx.current.divider ? [menu.dividerGroup()] : menu.groups()}
                label={t(lastCtx.current.divider ? 'tree.dividerMenu' : 'tree.menu')}
                restoreFocus
                onClose={() => setCtxMenu(null)}
              />
            )}
          </div>,
          document.body,
        )}

      {menu.dialogs}

      {emojiOpen && (
        <EmojiPicker
          anchorRef={iconBtnRef}
          hasIcon={!!page.icon}
          onSelect={(icon) => updatePage.mutate({ id: page.id, input: { icon } })}
          onRemove={() => updatePage.mutate({ id: page.id, input: { icon: null } })}
          onClose={() => setEmojiOpen(false)}
        />
      )}

      {hasChildren && kids.mounted && (
        // Opens by growing its row track (0fr → 1fr) and closes the same way, faster (index.css .nd-tree-kids).
        <div className={`nd-tree-kids ${kids.leaving ? 'nd-out' : ''}`} role="group">
          <div>{kidsList}</div>
        </div>
      )}
    </div>
  )
})
