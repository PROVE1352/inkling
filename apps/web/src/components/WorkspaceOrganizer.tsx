import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  defaultAnnouncements,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { WORKSPACE_GROUPS_MAX, WORKSPACE_GROUP_DEPTH_MAX, WORKSPACE_GROUP_NAME_MAX, groupTree, placeGroups, type WorkspaceDTO, type WorkspaceGroupDTO } from '@inkling/shared'
import { useWorkspaces } from '../api'
import { dropAtPointer, groupHome, stepDrop, type GroupDrop, type PartBox } from '../lib/groupDrag'
import { arrangeWorkspaces, dropInList, groupOfHeading, groupPath, groupsIn, groupsWithin, headingId, moveId } from '../lib/workspaceListing'
import { useWorkspaceGroups, useWorkspaceListingChange } from '../workspaceListingApi'
import { useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, EditIcon, FolderIcon, GripIcon, PlusIcon, RestoreIcon, TrashIcon } from './Icons'
import type { MenuItem } from './MenuList'
import { RowMenu } from './RowMenu'
import { Group } from './SettingsRows'
import { Button } from './ui/Button'
import { Input } from './ui/Field'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { GuestBadge } from './GuestBadge'

// Arranging one's own workspace list (docs/adr/2300-*, 3171-*): every group is one part, its heading with a handle and a
// menu (rename, a group inside, order, another group, archive all, delete) over its workspaces; what is inside a group
// stands further in. The handles move a workspace or a group anywhere, a group with all it holds; the menus do the same
// without dragging. Shown in a dialog from the switcher and in Settings › Sidebar.

/** How much further in a group inside another one stands. */
const INDENT = 20
const inset = (depth: number): CSSProperties | undefined => (depth ? { paddingLeft: depth * INDENT } : undefined)

const KEYS: Record<string, 'up' | 'down' | 'out' | 'in'> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'out', ArrowRight: 'in' }
/** While a group is dragged the rows stay where they are and a line shows the place, as in the page tree. */
const still = () => null

/** A box with a lid: "archive". Drawn here (one use) rather than added to the shared icon set. */
function ArchiveIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3" y="4" width="18" height="5" rx="1" />
      <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4" />
    </svg>
  )
}

interface Part {
  /** null = the workspaces without a group */
  id: string | null
  label: string
  depth: number
  items: WorkspaceDTO[]
}

export function WorkspaceOrganizer() {
  const t = useT()
  const workspaces = useWorkspaces().data ?? []
  const groups = useWorkspaceGroups()
  const change = useWorkspaceListingChange()
  const [live, setLive] = useState('')
  const [adding, setAdding] = useState<string | null>(null)
  // the group being dragged, and where it would go
  const [held, setHeld] = useState<{ id: string; keys: boolean } | null>(null)
  const [drop, setDropState] = useState<GroupDrop | null>(null)
  const dropRef = useRef<GroupDrop | null>(null)
  const setDrop = (d: GroupDrop | null) => {
    dropRef.current = d
    setDropState(d)
  }
  const a = arrangeWorkspaces(workspaces, groups)
  const parts: Part[] = [
    { id: null, label: groups.length ? t('wsGroups.ungrouped') : t('wsGroups.workspaces'), depth: 0, items: a.ungrouped },
    ...a.groups.map(({ group, depth, items }) => ({ id: group.id, label: group.name, depth, items })),
  ]
  // One list with the headings in it: a row dragged past a heading is in that group, and the heading makes way like a row.
  const list = parts.flatMap((p) => [headingId(p.id), ...p.items.map((w) => w.id)])

  const nameOf = (id: string) => groups.find((g) => g.id === id)?.name ?? ''
  const placeOf = (id: string, d: GroupDrop) => ({
    name: nameOf(id),
    group: d.parentId ? groupPath(groups, d.parentId) : t('wsGroups.top'),
    pos: d.ids.indexOf(id) + 1,
    total: d.ids.length,
  })
  // A group moves by the keys from place to place, not by pixels: this answers the key itself and gives no coordinates.
  // Read through a ref: the sensor keeps the function it started with.
  const step = useRef<KeyboardCoordinateGetter>(null)
  step.current = (event, args) => {
    const id = groupOfHeading(args.active)
    if (!id) return sortableKeyboardCoordinates(event, args)
    const key = KEYS[event.code]
    if (!key) return
    event.preventDefault()
    const next = dropRef.current && stepDrop(groups, id, dropRef.current, key)
    if (!next) return
    setDrop(next)
    setLive(t('wsGroups.at', placeOf(id, next)))
  }
  const [keyboard] = useState(() => ({ coordinateGetter: ((event, args) => step.current?.(event, args)) as KeyboardCoordinateGetter }))
  const sensors = useSensors(
    // the page tree's thresholds (AppDnd): a finger needs a long press so the list still scrolls
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, keyboard),
  )
  const put = (groupId: string | null, ids: string[], id: string) => {
    change.mutate({ kind: 'orderWorkspaces', groupId, ids })
    const at = { name: workspaces.find((w) => w.id === id)?.name ?? '', pos: ids.indexOf(id) + 1, total: ids.length }
    setLive(parts.length > 1 ? t('wsGroups.movedIn', { ...at, group: groupId ? groupPath(groups, groupId) : parts[0].label }) : t('wsGroups.moved', at))
  }

  // For a group: where the pointer is and where every part is now (the rects follow the scrolling), read in onDragMove.
  const collide: CollisionDetection = (args) => {
    if (!groupOfHeading(args.active.id)) return closestCenter(args)
    if (!args.pointerCoordinates) return []
    const boxes: PartBox[] = []
    for (const p of parts) {
      const h = args.droppableRects.get(headingId(p.id))
      if (!h) continue
      const last = p.items.length ? args.droppableRects.get(p.items[p.items.length - 1].id) : undefined
      boxes.push({ id: p.id, top: h.top, head: h.bottom, bottom: Math.max(h.bottom, last?.bottom ?? 0) })
    }
    return [{ id: args.active.id, data: { y: args.pointerCoordinates.y, boxes } }]
  }
  const onDragStart = (e: DragStartEvent) => {
    const id = groupOfHeading(e.active.id)
    if (!id) return
    const keys = e.activatorEvent instanceof KeyboardEvent
    setAdding(null)
    setHeld({ id, keys })
    setDrop(keys ? groupHome(groups, id) : null)
  }
  const onDragMove = (e: DragMoveEvent) => {
    const at = e.collisions?.[0]?.data as { y: number; boxes?: PartBox[] } | undefined
    if (held && !held.keys && at?.boxes) setDrop(dropAtPointer(groups, held.id, at.boxes, at.y, Math.round(e.delta.x / INDENT)))
  }
  const letGo = () => {
    setHeld(null)
    setDrop(null)
  }
  const onDragEnd = (e: DragEndEvent) => {
    const id = String(e.active.id)
    if (held) {
      const to = dropRef.current
      if (to && !to.stays) {
        change.mutate({ kind: 'orderGroups', parentId: to.parentId, ids: to.ids })
        setLive(t('wsGroups.movedIn', placeOf(held.id, to)))
      }
      letGo()
      return
    }
    const to = e.over && dropInList(list, list.indexOf(id), list.indexOf(String(e.over.id)))
    if (to) put(to.groupId, to.ids, id)
  }
  // dnd-kit names things by id; a group's places are said in `live` instead
  const say = (key: keyof Announcements) => (args: never) =>
    groupOfHeading((args as DragEndEvent).active.id) ? undefined : (defaultAnnouncements[key] as (a: never) => string | undefined)(args)

  // the line may be outside the window when the keys moved it
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (held?.keys) root.current?.querySelector('[data-drop-line]')?.scrollIntoView({ block: 'nearest' })
  }, [held, drop])

  const moving = held ? groupsWithin(groups, held.id) : null
  // the field for a group inside `adding` stands where the new one will: after everything in it
  const addAt = adding ? Math.max(...[...groupsWithin(groups, adding)].map((id) => parts.findIndex((p) => p.id === id))) : -1

  return (
    <div ref={root} data-testid="ws-organizer" className="flex flex-col gap-4">
      <DndContext
        sensors={sensors}
        collisionDetection={collide}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={letGo}
        accessibility={{
          screenReaderInstructions: { draggable: t('wsGroups.dragInstructions') },
          announcements: { onDragStart: say('onDragStart'), onDragOver: say('onDragOver'), onDragEnd: say('onDragEnd'), onDragCancel: say('onDragCancel') } as Announcements,
        }}
      >
        <SortableContext items={list} strategy={held ? still : verticalListSortingStrategy}>
          <div>
            {parts.map((p, i) => (
              <div key={p.id ?? ''} className={`relative ${i === 0 ? '' : p.depth ? 'mt-1' : 'mt-4'} ${p.id && moving?.has(p.id) ? 'opacity-40' : ''}`}>
                <WorkspaceSection
                  part={p}
                  groups={groups}
                  into={!!p.id && drop?.into === p.id && !drop.stays}
                  onOrder={(ids, id) => put(p.id, ids, id)}
                  onAddInside={() => setAdding(p.id)}
                />
                {drop && !drop.into && !drop.stays && drop.after === p.id && (
                  <div
                    data-drop-line
                    style={{ left: drop.depth * INDENT + 8 }}
                    className="pointer-events-none absolute -bottom-0.5 right-2 h-0.5 rounded bg-accent"
                  />
                )}
                {i === addAt && adding && (
                  <div className="px-2 py-1" style={{ paddingLeft: (parts.find((x) => x.id === adding)!.depth + 1) * INDENT + 8 }}>
                    <NameField
                      label={t('wsGroups.newInside', { name: nameOf(adding) })}
                      placeholder={t('wsGroups.newGroup')}
                      onDone={(name) => {
                        if (name) change.mutate({ kind: 'createGroup', name, parentId: adding })
                        setAdding(null)
                      }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </SortableContext>
        {createPortal(
          <DragOverlay dropAnimation={null}>
            {held && !held.keys ? (
              <div className="pointer-events-none w-fit max-w-[240px] translate-x-3 translate-y-7 truncate nd-menu px-2! py-1! text-sm text-ink">
                {nameOf(held.id)}
              </div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
      {a.archived.length > 0 && (
        <section aria-label={t('wsGroups.archived')} data-testid="ws-organizer-archived">
          <h4 className="nd-label px-2!">
            {t('wsGroups.archived')}
            <span className="font-normal">{t('wsGroups.archivedHint')}</span>
          </h4>
          <ul>
            {a.archived.map((w) => (
              <li key={w.id} data-ws-id={w.id} className="nd-row">
                <WorkspaceAvatar name={w.name} icon={w.icon} size={20} />
                <span className="min-w-0 flex-1 truncate text-sub">{w.name}</span>
                {w.role === 'guest' && <GuestBadge />}
                {w.listing?.groupId && <span className="hidden max-w-[10rem] truncate text-xs text-sub sm:inline">{groupPath(groups, w.listing.groupId)}</span>}
                <Button
                  size="sm"
                  icon={<RestoreIcon size={13} />}
                  aria-label={t('wsGroups.unarchiveWs', { name: w.name })}
                  onClick={() => change.mutate({ kind: 'listing', workspaceId: w.id, archived: false })}
                >
                  {t('wsGroups.unarchive')}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <NewGroup full={groups.length >= WORKSPACE_GROUPS_MAX} />
      <span className="sr-only" aria-live="polite">
        {live}
      </span>
    </div>
  )
}

function NewGroup({ full }: { full: boolean }) {
  const t = useT()
  const change = useWorkspaceListingChange()
  const [name, setName] = useState('')
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const n = name.trim()
    if (!n || full) return
    change.mutate({ kind: 'createGroup', name: n })
    setName('')
  }
  return (
    <div>
      <form onSubmit={add} className="flex gap-2 px-2">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={WORKSPACE_GROUP_NAME_MAX}
          placeholder={t('wsGroups.groupNamePlaceholder')}
          aria-label={t('wsGroups.newGroup')}
          disabled={full}
          className="flex-1"
        />
        <Button type="submit" disabled={full || !name.trim()}>
          {t('wsGroups.add')}
        </Button>
      </form>
      {full && <p className="px-2 pt-1 text-xs text-sub">{t('wsGroups.limit', { max: WORKSPACE_GROUPS_MAX })}</p>}
    </div>
  )
}

/** A name typed in the list: Enter or leaving the field keeps it, Escape does not. */
function NameField({ value = '', label, placeholder, onDone }: { value?: string; label: string; placeholder?: string; onDone: (name: string | null) => void }) {
  const [draft, setDraft] = useState(value)
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <Input
      autoFocus
      value={draft}
      maxLength={WORKSPACE_GROUP_NAME_MAX}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(draft.trim())}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') finish(draft.trim())
        if (e.key === 'Escape') {
          e.stopPropagation()
          finish(null)
        }
      }}
      className="flex-1"
    />
  )
}

function WorkspaceSection({
  part,
  groups,
  into,
  onOrder,
  onAddInside,
}: {
  part: Part
  groups: WorkspaceGroupDTO[]
  /** a dragged group would go inside this one */
  into: boolean
  onOrder: (ids: string[], moved: string) => void
  onAddInside: () => void
}) {
  const t = useT()
  const { id, label, items } = part
  const ids = items.map((w) => w.id)
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } = useSortable({ id: headingId(id), disabled: { draggable: !id } })
  const move = (from: number, to: number) => onOrder(moveId(ids, from, to), ids[from])
  const group = groups.find((g) => g.id === id)
  return (
    <section aria-label={id ? groupPath(groups, id) : label} data-section={id ?? 'ungrouped'} style={inset(part.depth)}>
      <div ref={setNodeRef} style={shifted(transform, transition)} className={into ? 'rounded-md bg-active' : ''}>
        {group ? (
          <GroupHeading
            group={group}
            depth={part.depth}
            groups={groups}
            onAddInside={onAddInside}
            handle={<Handle name={label} setRef={setActivatorNodeRef} attributes={attributes} listeners={listeners} />}
          />
        ) : (
          <h4 className="nd-label px-2!">
            <span className="truncate">{label}</span>
          </h4>
        )}
        {items.length === 0 && !(id && groupsIn(groups, id).length) && <p className={`py-1 pr-2 text-sm text-sub ${id ? 'pl-7.5' : 'pl-2'}`}>{t('wsGroups.empty')}</p>}
      </div>
      {items.length > 0 && (
        <ul>
          {items.map((w, i) => (
            <WorkspaceRow
              key={w.id}
              ws={w}
              groups={groups}
              first={i === 0}
              last={i === items.length - 1}
              onUp={() => move(i, i - 1)}
              onDown={() => move(i, i + 1)}
            />
          ))}
        </ul>
      )}
    </section>
  )
}

function GroupHeading({
  group: g,
  depth,
  groups,
  onAddInside,
  handle,
}: {
  group: WorkspaceGroupDTO
  depth: number
  groups: WorkspaceGroupDTO[]
  onAddInside: () => void
  handle: React.ReactNode
}) {
  const t = useT()
  const change = useWorkspaceListingChange()
  const workspaces = useWorkspaces().data ?? []
  const [renaming, setRenaming] = useState(false)

  const within = groupsWithin(groups, g.id)
  // archived ones stand under Archived and still belong to their group
  const members = workspaces.filter((w) => w.listing?.groupId && within.has(w.listing.groupId))
  const allArchived = members.length > 0 && members.every((w) => w.listing?.archived)
  const parentId = groups.find((x) => x.id === g.parentId)?.id ?? null
  const siblings = groupsIn(groups, parentId)
  const at = siblings.indexOf(g.id)
  const move = (to: number) => change.mutate({ kind: 'orderGroups', parentId, ids: moveId(siblings, at, to) })
  const endOf = (id: string | null) => [...groupsIn(groups, id).filter((x) => x !== g.id), g.id]
  const target = (id: string | null, label: string, level: number): MenuItem => ({
    id: `into-${id ?? ''}`,
    label,
    depth: level,
    icon: id === parentId ? <CheckIcon size={16} /> : null,
    checked: id === parentId,
    state: '',
    onSelect: () => id !== parentId && change.mutate({ kind: 'orderGroups', parentId: id, ids: endOf(id) }),
  })
  const targets = groupTree(groups)
    .filter(({ group: x }) => !within.has(x.id) && typeof placeGroups(groups, x.id, endOf(x.id)) !== 'string')
    .map(({ group: x, depth: level }) => target(x.id, x.name, level))
  const askDelete = async () => {
    const what =
      parentId !== null
        ? t('wsGroups.deleteGroupConfirmIn', { name: g.name, parent: groups.find((x) => x.id === parentId)!.name })
        : t(within.size > 1 ? 'wsGroups.deleteGroupConfirmTop' : 'wsGroups.deleteGroupConfirm', { name: g.name })
    if (await askConfirm(what, t('wsGroups.delete'))) change.mutate({ kind: 'deleteGroup', id: g.id })
  }

  return (
    <div className="nd-label px-2!" data-group-id={g.id}>
      {handle}
      {renaming ? (
        <NameField
          value={g.name}
          label={t('wsGroups.renameGroup', { name: g.name })}
          onDone={(name) => {
            if (name && name !== g.name) change.mutate({ kind: 'updateGroup', id: g.id, name })
            setRenaming(false)
          }}
        />
      ) : (
        <h4 className="min-w-0 flex-1 truncate">{g.name}</h4>
      )}
      <RowMenu
        label={t('wsGroups.manageGroup', { name: g.name })}
        groups={[
          [
            { id: 'rename', label: t('wsGroups.rename'), icon: <EditIcon size={16} />, onSelect: () => setRenaming(true) },
            ...(depth < WORKSPACE_GROUP_DEPTH_MAX - 1 && groups.length < WORKSPACE_GROUPS_MAX
              ? [{ id: 'add', label: t('wsGroups.addInside'), icon: <PlusIcon size={16} />, onSelect: onAddInside }]
              : []),
          ],
          [
            ...(at > 0 ? [{ id: 'up', label: t('wsGroups.up'), icon: <ArrowUpIcon size={16} />, onSelect: () => move(at - 1) }] : []),
            ...(at < siblings.length - 1 ? [{ id: 'down', label: t('wsGroups.down'), icon: <ArrowDownIcon size={16} />, onSelect: () => move(at + 1) }] : []),
            ...(targets.length || parentId
              ? [{ id: 'into', label: t('wsGroups.into'), icon: <FolderIcon size={16} />, groups: [[target(null, t('wsGroups.top'), 0)], targets] }]
              : []),
          ],
          members.length > 0
            ? [
                {
                  id: 'archive',
                  label: t(allArchived ? 'wsGroups.unarchiveAll' : 'wsGroups.archiveAll'),
                  icon: allArchived ? <RestoreIcon size={16} /> : <ArchiveIcon size={16} />,
                  onSelect: () => change.mutate({ kind: 'archiveGroup', id: g.id, archived: !allArchived }),
                },
              ]
            : [],
          [{ id: 'delete', label: t('wsGroups.delete'), icon: <TrashIcon size={16} />, danger: true, onSelect: () => void askDelete() }],
        ]}
      />
    </div>
  )
}

type Sortable = ReturnType<typeof useSortable>

function Handle({ name, setRef, attributes, listeners }: { name: string; setRef: Sortable['setActivatorNodeRef']; attributes: Sortable['attributes']; listeners: Sortable['listeners'] }) {
  const t = useT()
  return (
    <button
      type="button"
      ref={setRef}
      {...attributes}
      {...listeners}
      aria-label={t('wsGroups.dragHandle', { name })}
      title={t('wsGroups.dragHandle', { name })}
      className="nd-tap -mx-1 flex h-7 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-sub hover:text-ink active:cursor-grabbing"
    >
      <GripIcon size={15} />
    </button>
  )
}

const shifted = (transform: { x: number; y: number } | null, transition: string | undefined) => ({
  transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined,
  transition,
})

function WorkspaceRow({
  ws,
  groups,
  first,
  last,
  onUp,
  onDown,
}: {
  ws: WorkspaceDTO
  groups: WorkspaceGroupDTO[]
  first: boolean
  last: boolean
  onUp: () => void
  onDown: () => void
}) {
  const t = useT()
  const change = useWorkspaceListingChange()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: ws.id })
  const inGroup = groups.find((g) => g.id === ws.listing?.groupId)?.id ?? null
  const put = (groupId: string | null) => change.mutate({ kind: 'listing', workspaceId: ws.id, groupId })
  return (
    <li
      ref={setNodeRef}
      data-ws-id={ws.id}
      style={shifted(transform, transition)}
      className={`nd-row relative bg-[var(--color-app)] ${isDragging ? 'z-10 shadow-lg' : ''}`}
    >
      <Handle name={ws.name} setRef={setActivatorNodeRef} attributes={attributes} listeners={listeners} />
      <WorkspaceAvatar name={ws.name} icon={ws.icon} size={20} />
      <span className="min-w-0 flex-1 truncate">{ws.name}</span>
      {ws.role === 'guest' && <GuestBadge />}
      <RowMenu
        label={t('wsGroups.manageWs', { name: ws.name })}
        groups={[
          [
            ...(first ? [] : [{ id: 'up', label: t('wsGroups.up'), icon: <ArrowUpIcon size={16} />, onSelect: onUp }]),
            ...(last ? [] : [{ id: 'down', label: t('wsGroups.down'), icon: <ArrowDownIcon size={16} />, onSelect: onDown }]),
          ],
          groups.length > 0
            ? [{ id: '', name: t('wsGroups.ungrouped'), depth: 0 }, ...groupTree(groups).map(({ group, depth }) => ({ id: group.id, name: group.name, depth }))].map((g) => ({
                id: `group-${g.id}`,
                label: g.name,
                depth: g.depth,
                icon: (g.id || null) === inGroup ? <CheckIcon size={16} /> : null,
                checked: (g.id || null) === inGroup,
                state: '',
                onSelect: () => (g.id || null) !== inGroup && put(g.id || null),
              }))
            : [],
          [
            {
              id: 'archive',
              label: t('wsGroups.archive'),
              icon: <ArchiveIcon size={16} />,
              onSelect: () => change.mutate({ kind: 'listing', workspaceId: ws.id, archived: true }),
            },
          ],
        ]}
      />
    </li>
  )
}

/** Settings › Sidebar: the same editor in a settings group. */
export function WorkspaceListSettings() {
  const t = useT()
  return (
    <Group title={t('wsGroups.title')} help={t('wsGroups.desc')}>
      <div className="px-2 py-1">
        <WorkspaceOrganizer />
      </div>
    </Group>
  )
}
