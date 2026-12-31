import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { PageMetaDTO, PageScope, UpdatePageInput } from '@inkling/shared'
import { orderPageTree } from '@inkling/shared'
import { useMovePages, usePages, useUpdatePage, useWorkspaces } from '../../api'
import { useMoveDivider } from '../../sidebarOrderApi'
import { PageIconGlyph } from '../PageIconGlyph'
import { usePointerAt } from './pointer'
import { toast } from '../../lib/toast'
import { mayComeUnderLimit } from '../../lib/askLimit'
import { comesUnderLimit } from '../../lib/pageLimit'
import { getActiveEditor } from '../../lib/activeEditor'
import { getActiveCanvas } from '../../lib/activeCanvas'
import { dropPageLink } from '../../lib/dropPageLink'
import { requestTreeExpand } from '../../lib/treeExpand'
import { useT } from '../../i18n'

// ---------------------------------------------------------------------------
// Drag state store. Lifted out of PageTree — the app-level DndContext owns it now. A row subscribes to
// its own part (useTreeRowDrag): in a context, every step of the pointer drew all rows again, 600 ms a
// step with 1,100 of them (docs/PERFORMANCE.md, 0.47.1).
// ---------------------------------------------------------------------------

export type DropPosition = 'before' | 'after' | 'child'
export type OverState = { id: string; position: DropPosition } | null

type TreeDrag = {
  activeId: string | null
  /** every row dragged together (multi-select drag), [activeId] for a single row */
  dragIds: string[]
  /** the page whose divider line is being moved (docs/adr/2767-*) */
  divider: string | null
}
const NO_DRAG: TreeDrag = { activeId: null, dragIds: [], divider: null }

function createTreeDragStore() {
  const listeners = new Set<() => void>()
  const store = {
    /** replaced when a drag starts and ends, the same object while the pointer moves */
    drag: NO_DRAG,
    over: null as OverState,
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
    set: (drag: TreeDrag, over: OverState) => {
      if (drag === store.drag && over?.id === store.over?.id && over?.position === store.over?.position) return
      store.drag = drag
      store.over = over
      for (const l of listeners) l()
    },
  }
  return store
}
const TreeDragContext = createContext(createTreeDragStore())

/** What a drag does to one row: it is dragged, or this is where the drop would go. Redraws only this row. */
export function useTreeRowDrag(id: string): DropPosition | 'dragged' | null {
  const store = useContext(TreeDragContext)
  return useSyncExternalStore(store.subscribe, () =>
    store.drag.dragIds.includes(id) ? 'dragged' : store.over?.id === id ? store.over.position : null,
  )
}

/** The drag that is on, without where it is: changes when one starts and ends. */
export function useTreeDrag(): TreeDrag {
  const store = useContext(TreeDragContext)
  return useSyncExternalStore(store.subscribe, () => store.drag)
}

// Cross-boundary drop target ids (must match the useDroppable ids in PageView / CanvasView)
export const EDITOR_DROP_ID = 'editor-drop'
export const CANVAS_DROP_ID = 'canvas-drop'

const DIVIDER_PREFIX = 'divider:'
/** Draggable id of the line above a page's row. */
export const dividerDragId = (pageId: string) => `${DIVIDER_PREFIX}${pageId}`

// Section-root drop zone id — the sidebar section header/empty area (PageTree.TreeSection)
// registers useDroppable with it. onDragEnd detects the prefix and moves to that scope's root.
const SECTION_ROOT_PREFIX = 'section-root:'
export function sectionRootDropId(scope: PageScope, variant: 'head' | 'empty') {
  return `${SECTION_ROOT_PREFIX}${scope}:${variant}`
}
function parseSectionRoot(id: string): PageScope | null {
  if (!id.startsWith(SECTION_ROOT_PREFIX)) return null
  return id.slice(SECTION_ROOT_PREFIX.length).startsWith('private') ? 'private' : 'shared'
}

// App-level DndContext: handles sidebar tree reordering and cross-boundary drops into the
// editor/canvas in one context. AppLayout wraps the sidebar (desktop + drawer) and the main Outlet with it.
// Module constants: useSensor memoizes on the options object. Inline literals produced new
// sensors (→ new activators → new dnd-kit context) on every AppDnd render, re-rendering every
// draggable sidebar row on each navigation (docs/adr/0708-*).
const MOUSE_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } }
const TOUCH_SENSOR_OPTIONS = { activationConstraint: { delay: 250, tolerance: 8 } }

// Collision detection uses the pointer (not the overlay rect) — consistent with resolve, which
// computes before/after/child from the pointer Y. Falls back to rect intersection when the
// pointer is over no drop zone.
// A row the pointer is on is asked of the browser first: looking through the rectangles of 1,100 rows took
// 25 ms each step (docs/PERFORMANCE.md, 0.47.1). All elements there, as the box of the preview is the topmost.
const rowOrZone: CollisionDetection = (args) => {
  const at = args.pointerCoordinates
  if (at && document.elementsFromPoint)
    for (const el of document.elementsFromPoint(at.x, at.y)) {
      const row = el.closest<HTMLElement>('[role="tree"] [data-row-id]')?.dataset.rowId
      if (row && args.droppableRects.has(row)) return [{ id: row }]
    }
  const hits = pointerWithin(args)
  return hits.length ? hits : rectIntersection(args)
}

/** The row on the screen: on a phone the sidebar of wide screens is there too, not shown, with the same rows. */
const rowElement = (id: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-row-id="${id}"]`)].find((el) => el.getBoundingClientRect().height > 0)

export function AppDnd({ wsId, children }: { wsId: string; children: ReactNode }) {
  const t = useT()
  const pagesQuery = usePages(wsId)
  const updatePage = useUpdatePage(wsId)
  const movePages = useMovePages(wsId)
  const moveDivider = useMoveDivider(wsId)
  // The sidebar's order (docs/adr/2590-*, 2591-*): neighbours for a drop are the rows the person sees.
  const rootSort = useWorkspaces().data?.find((w) => w.id === wsId)?.rootSort
  const pages = useMemo(() => orderPageTree(pagesQuery.data ?? [], rootSort), [pagesQuery.data, rootSort])

  const byId = useMemo(() => {
    const m = new Map<string, PageMetaDTO>()
    for (const p of pages) m.set(p.id, p)
    return m
  }, [pages])

  const childrenMap = useMemo(() => {
    const m = new Map<string | null, PageMetaDTO[]>()
    for (const p of pages) {
      const arr = m.get(p.parentId) ?? []
      arr.push(p)
      m.set(p.parentId, arr)
    }
    return m
  }, [pages])

  const descendantsOf = useCallback(
    (id: string): Set<string> => {
      const out = new Set<string>()
      const stack = [id]
      while (stack.length) {
        const cur = stack.pop()!
        for (const c of childrenMap.get(cur) ?? []) {
          if (!out.has(c.id)) {
            out.add(c.id)
            stack.push(c.id)
          }
        }
      }
      return out
    },
    [childrenMap],
  )

  // A parent (or a section's top level) whose children are sorted by title: dropping between them would
  // change nothing anyone sees, so only moves in from elsewhere count there (docs/adr/2591-*).
  const sortedByTitle = useCallback(
    (parentId: string | null, scope: PageScope): boolean =>
      parentId ? byId.get(parentId)?.childSort === 'title' : rootSort?.[scope] === 'title',
    [byId, rootSort],
  )
  const alreadyThere = useCallback(
    (id: string, parentId: string | null, scope: PageScope): boolean => {
      const p = byId.get(id)
      return !!p && p.parentId === parentId && (parentId !== null || (p.scope === 'private') === (scope === 'private'))
    },
    [byId],
  )

  // Visible sidebar order (shared roots → private roots, DFS per subtree). Keeps relative order in multi-moves.
  const visualOrder = useMemo(() => {
    const idx = new Map<string, number>()
    const walk = (list: PageMetaDTO[]) => {
      for (const p of list) {
        if (idx.has(p.id)) continue
        idx.set(p.id, idx.size)
        walk(childrenMap.get(p.id) ?? [])
      }
    }
    const roots = pages.filter((p) => !p.parentId || !byId.has(p.parentId))
    walk(roots.filter((p) => p.scope !== 'private'))
    walk(roots.filter((p) => p.scope === 'private'))
    return idx
  }, [pages, byId, childrenMap])

  // Normalize drag targets: drop vanished ids → drop descendants whose ancestor is also selected
  // (top-most only) → sort by visible order.
  const normalizeIds = useCallback(
    (ids: string[]): string[] => {
      const set = new Set(ids.filter((id) => byId.has(id)))
      const top = [...set].filter((id) => {
        const seen = new Set<string>()
        let cur = byId.get(id)?.parentId ?? null
        while (cur && !seen.has(cur)) {
          if (set.has(cur)) return false
          seen.add(cur)
          cur = byId.get(cur)?.parentId ?? null
        }
        return true
      })
      return top.sort(
        (a, b) => (visualOrder.get(a) ?? Infinity) - (visualOrder.get(b) ?? Infinity),
      )
    },
    [byId, visualOrder],
  )

  const [store] = useState(createTreeDragStore)
  const { activeId, dragIds, divider } = useSyncExternalStore(store.subscribe, () => store.drag)
  // Also kept in a ref so resolve/onDragEnd read the latest drag group synchronously.
  const dragIdsRef = useRef<string[]>([])

  const [collisionDetection, pointer] = usePointerAt(rowOrZone)

  // Mouse (and pen) drags after 5px of movement; a finger must long-press (250 ms, staying within 8px).
  // With a single PointerSensor, swiping the tree up/down on touch started a drag after 5px and
  // blocked scrolling (phone drawer). Touch is handled separately by TouchSensor.
  const sensors = useSensors(
    useSensor(MouseSensor, MOUSE_SENSOR_OPTIONS),
    useSensor(TouchSensor, TOUCH_SENSOR_OPTIONS),
  )

  // Hit test over tree rows. When over is editor-drop/canvas-drop there is no data-row-id, so this
  // returns null → no tree indicator is drawn (cross-boundary drop highlighting is each
  // droppable's isOver).
  const resolve = useCallback(
    (e: DragMoveEvent | DragEndEvent): OverState => {
      const aId = String(e.active.id)
      const oId = e.over ? String(e.over.id) : null
      if (aId.startsWith(DIVIDER_PREFIX)) {
        // A line stays in its list: it goes above the row under the pointer, or above the next one.
        const src = byId.get(aId.slice(DIVIDER_PREFIX.length))
        let row = oId ? byId.get(oId) : undefined
        const el = oId ? rowElement(oId) : null
        if (!src || !row || !el) return null
        const box = el.getBoundingClientRect()
        const y = pointer.current?.y ?? box.top
        let below = y > box.top + box.height / 2
        while (row && (row.parentId !== src.parentId || row.scope !== src.scope)) {
          row = row.parentId ? byId.get(row.parentId) : undefined
          below = true
        }
        if (!row) return null
        const list = (childrenMap.get(src.parentId) ?? []).filter((p) => p.scope === src.scope)
        const to = below ? list[list.indexOf(row) + 1] : row
        return !to || to.id === src.id || to.dividerBefore ? null : { id: to.id, position: 'before' }
      }
      if (!oId || oId === aId) return null
      const moving = dragIdsRef.current.length ? dragIdsRef.current : [aId]
      const el = rowElement(oId)
      if (!el) return null
      const rect = el.getBoundingClientRect()
      const rel = ((pointer.current?.y ?? rect.top) - rect.top) / rect.height
      const position: DropPosition = rel < 0.3 ? 'before' : rel > 0.7 ? 'after' : 'child'
      // Moving items and their descendants cannot be the drop target/new parent (prevents cycles → no-op).
      const bad = new Set<string>(moving)
      for (const id of moving) for (const d of descendantsOf(id)) bad.add(d)
      if (bad.has(oId)) return null
      const parentId = position === 'child' ? oId : byId.get(oId)?.parentId ?? null
      if (parentId && bad.has(parentId)) return null
      // between title-sorted siblings: no line to show when nothing would move in (docs/adr/2591-*)
      if (position !== 'child') {
        const scope = byId.get(oId)?.scope ?? 'shared'
        if (sortedByTitle(parentId, scope) && moving.every((id) => alreadyThere(id, parentId, scope))) return null
      }
      return { id: oId, position }
    },
    [byId, childrenMap, descendantsOf, sortedByTitle, alreadyThere, pointer],
  )

  const onDragStart = (e: DragStartEvent) => {
    const aId = String(e.active.id)
    if (aId.startsWith(DIVIDER_PREFIX)) {
      store.set({ ...NO_DRAG, divider: aId.slice(DIVIDER_PREFIX.length) }, null)
      return
    }
    // If the row is part of a multi-selection, data.ids carries the whole selection (otherwise just itself).
    const raw = (e.active.data.current?.ids as string[] | undefined) ?? [aId]
    const ids = normalizeIds(raw.includes(aId) ? raw : [aId])
    const next = ids.length ? ids : [aId]
    dragIdsRef.current = next
    store.set({ ...NO_DRAG, activeId: aId, dragIds: next }, null)
  }
  const onDragMove = (e: DragMoveEvent) => {
    // a last step can come after Esc: the sign of where it would go must not stay
    if (store.drag !== NO_DRAG) store.set(store.drag, resolve(e))
  }

  // ---- Editor drop: a link to the page, in the block at the drop point ----
  const insertIntoEditor = (page: PageMetaDTO, at: { x: number; y: number }) => {
    const active = getActiveEditor()
    if (!active) return
    if (page.id === active.pageId) return // a page dropped into its own body → no-op
    dropPageLink(active.editor, { href: `/w/${wsId}/p/${page.id}`, title: page.title || t('common.untitled') }, at)
  }

  // Send the computed moves. One → the single-page hook (optimistic + rollback); several → the
  // batch hook (one invalidation).
  const commitMoves = (all: { id: string; input: UpdatePageInput }[], asked = false) => {
    // Under a title-sorted parent the position is the title's: a page already there stays put, a page
    // moving in only changes its parent (the server refuses a reorder there, docs/adr/2591-*).
    const moves = all.flatMap((m) => {
      const target = m.input.parentId ?? null
      const scope = m.input.scope ?? byId.get(m.id)?.scope ?? 'shared'
      if (m.input.parentId === undefined || !sortedByTitle(target, scope)) return [m]
      if (alreadyThere(m.id, target, scope) && !m.input.scope) return []
      const { sortOrder: _drop, ...rest } = m.input
      return [{ id: m.id, input: rest }]
    })
    if (moves.length === 0) return
    // dropped into a page only some people see: said before it is done (docs/adr/3014-*)
    const into = moves.find((m) => m.input.parentId && m.input.parentId !== byId.get(m.id)?.parentId)?.input.parentId ?? null
    if (into && !asked && comesUnderLimit(pages, moves.map((m) => m.id), into)) {
      void mayComeUnderLimit(pages, moves.map((m) => m.id), into).then((ok) => ok && commitMoves(all, true))
      return
    }
    if (moves.length === 1) {
      updatePage.mutate(moves[0])
      return
    }
    movePages.mutate(moves, {
      onError: () => toast({ message: t('dnd.moveSomeFailed') }),
    })
  }

  const onDragEnd = (e: DragEndEvent) => {
    const aId = String(e.active.id)
    const overId = e.over ? String(e.over.id) : null
    const res = resolve(e)
    if (aId.startsWith(DIVIDER_PREFIX)) {
      const from = byId.get(aId.slice(DIVIDER_PREFIX.length))
      store.set(NO_DRAG, null)
      if (from && res) moveDivider.mutate({ from, to: res.id })
      return
    }
    // Skip pages that disappeared (via polling) during the drag.
    const moving = (dragIdsRef.current.length ? dragIdsRef.current : [aId]).filter((id) =>
      byId.has(id),
    )
    dragIdsRef.current = []
    store.set(NO_DRAG, null)
    const movingSet = new Set(moving)

    // Cross-boundary drop (editor/canvas): the page meta comes from the drag data. The
    // "dropped onto itself" no-op check happens in each target, which knows its own pageId
    // (editor: activeEditor store, canvas: CanvasInner).
    if (overId === EDITOR_DROP_ID || overId === CANVAS_DROP_ID) {
      const page = e.active.data.current?.page as PageMetaDTO | undefined
      const at = pointer.current
      if (!page || !at) return
      if (overId === EDITOR_DROP_ID) insertIntoEditor(page, at)
      else getActiveCanvas()?.addPageNodeAt(page.id, at)
      return
    }

    // Section-root drop zone: to the end of the root of another (or the same) section; across
    // sections, scope is sent too. shared→private rule violations (someone else's subpage etc.)
    // → server 400 → useUpdatePage rolls back.
    // A drop across the section boundary inherits the target scope and PATCHes it per item (spec §3).
    // Rule violations (making someone else's page private etc.) → server 400/403 → the hook rolls back.
    const scopeOf = (id: string, targetScope: PageScope | undefined): Partial<UpdatePageInput> => {
      const dragged = byId.get(id)
      return targetScope && dragged && dragged.scope !== targetScope ? { scope: targetScope } : {}
    }
    const n = moving.length

    const rootScope = overId ? parseSectionRoot(overId) : null
    if (rootScope) {
      const roots = pages.filter(
        (p) =>
          p.parentId === null &&
          !movingSet.has(p.id) &&
          (rootScope === 'private' ? p.scope === 'private' : p.scope !== 'private'),
      )
      const maxOrder = roots.length ? Math.max(...roots.map((r) => r.sortOrder)) : 0
      commitMoves(
        moving.map((id, i) => ({
          id,
          input: { parentId: null, sortOrder: maxOrder + 1000 * (i + 1), ...scopeOf(id, rootScope) },
        })),
      )
      return
    }

    // ---- Tree reorder: insert the group (n items) as one block, keeping relative order ----
    if (!res) return
    const { id: oId, position } = res
    if (position === 'child') {
      const kids = pages.filter((p) => p.parentId === oId && !movingSet.has(p.id))
      const maxOrder = kids.length ? Math.max(...kids.map((k) => k.sortOrder)) : 0
      const targetScope = byId.get(oId)?.scope
      commitMoves(
        moving.map((id, i) => ({
          id,
          input: { parentId: oId, sortOrder: maxOrder + 1000 * (i + 1), ...scopeOf(id, targetScope) },
        })),
      )
      requestTreeExpand(oId)
    } else {
      const target = byId.get(oId)
      if (!target) return
      const parentId = target.parentId
      const sibs = pages.filter((p) => p.parentId === parentId && !movingSet.has(p.id))
      const idx = sibs.findIndex((s) => s.id === oId)
      // Spread n items evenly over (lo, hi). If one side is empty, use ±1000 steps. n=1 matches
      // the previous single-item computation.
      const lo = position === 'before' ? sibs[idx - 1]?.sortOrder : target.sortOrder
      const hi = position === 'before' ? target.sortOrder : sibs[idx + 1]?.sortOrder
      const orderAt = (i: number): number => {
        if (lo !== undefined && hi !== undefined) return lo + ((hi - lo) * (i + 1)) / (n + 1)
        if (lo === undefined) return (hi as number) - 1000 * (n - i)
        return lo + 1000 * (i + 1)
      }
      commitMoves(
        moving.map((id, i) => ({
          id,
          input: { parentId, sortOrder: orderAt(i), ...scopeOf(id, target.scope) },
        })),
      )
    }
  }

  const onDragCancel = () => {
    dragIdsRef.current = []
    store.set(NO_DRAG, null)
  }

  const activePage = activeId ? byId.get(activeId) : undefined

  return (
    <TreeDragContext.Provider value={store}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        {children}
        {/* Drag preview: title + a count badge for multi-drag. Drop-back animation is off.
            Drawn about one row below the pointer so it does not cover the target row's highlight. */}
        {createPortal(
          <DragOverlay dropAnimation={null}>
            {activePage ? (
              <div className="pointer-events-none flex max-w-[240px] translate-x-3 translate-y-7 items-center gap-1.5 rounded-md border border-line bg-app px-2 py-1 text-sm text-ink shadow-lg">
                <span className="shrink-0 text-[15px] leading-none"><PageIconGlyph page={activePage} size={15} /></span>
                <span className="min-w-0 truncate">{activePage.title || t('common.untitled')}</span>
                {dragIds.length > 1 && (
                  <span className="shrink-0 rounded-full bg-accent px-1.5 text-xs font-semibold leading-[18px] text-white">
                    {t('dnd.count', { count: dragIds.length })}
                  </span>
                )}
              </div>
            ) : divider ? (
              <div className="pointer-events-none w-40 translate-x-3 translate-y-4 rounded-md border border-line bg-app px-2 py-1.5 text-xs text-sub shadow-md">
                <span className="block truncate">{byId.get(divider)?.dividerLabel}</span>
                <span className="block h-px bg-accent" />
              </div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    </TreeDragContext.Provider>
  )
}
