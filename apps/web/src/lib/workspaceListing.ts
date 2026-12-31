import { groupTree, type WorkspaceDTO, type WorkspaceGroupDTO } from '@inkling/shared'

// A person's own arrangement of the workspace switcher (docs/adr/2300-*): ungrouped workspaces first
// (as before), then each group in the person's order with the groups inside it after its own workspaces
// (docs/adr/3171-*), then "Archived". Inside each part: the stored
// position, then the server's order (created first) for workspaces never moved. Pure, so the
// switcher, the command palette and the start page agree on one order.

export interface ArrangedGroup {
  group: WorkspaceGroupDTO
  /** 0 = at the top, 1 = inside a group, … */
  depth: number
  /** its own workspaces, without those of the groups inside it */
  items: WorkspaceDTO[]
}

export interface ArrangedWorkspaces {
  ungrouped: WorkspaceDTO[]
  groups: ArrangedGroup[]
  archived: WorkspaceDTO[]
}

/** Stable order inside one part: stored position first, unpositioned after them in list order. */
function byPosition(list: WorkspaceDTO[], index: Map<string, number>): WorkspaceDTO[] {
  return [...list].sort((a, b) => {
    const pa = a.listing?.position
    const pb = b.listing?.position
    if (pa !== undefined && pb !== undefined && pa !== pb) return pa - pb
    if (pa !== undefined && pb === undefined) return -1
    if (pa === undefined && pb !== undefined) return 1
    return (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0)
  })
}

export function arrangeWorkspaces(workspaces: readonly WorkspaceDTO[], groups: readonly WorkspaceGroupDTO[]): ArrangedWorkspaces {
  const index = new Map(workspaces.map((w, i) => [w.id, i]))
  const known = new Set(groups.map((g) => g.id))
  const live = workspaces.filter((w) => !w.listing?.archived)
  // a group id we do not know (deleted in another tab) counts as no group
  const groupOf = (w: WorkspaceDTO) => (w.listing?.groupId && known.has(w.listing.groupId) ? w.listing.groupId : null)
  return {
    ungrouped: byPosition(live.filter((w) => !groupOf(w)), index),
    groups: groupTree(groups).map(({ group, depth }) => ({ group, depth, items: byPosition(live.filter((w) => groupOf(w) === group.id), index) })),
    // archived: by name, so a long tail of old contests is easy to scan
    archived: workspaces
      .filter((w) => w.listing?.archived)
      .sort((a, b) => a.name.localeCompare(b.name) || (index.get(a.id) ?? 0) - (index.get(b.id) ?? 0)),
  }
}

/** Every workspace in switcher order (archived last): the command palette and "where to land". */
export function switcherOrder(workspaces: readonly WorkspaceDTO[], groups: readonly WorkspaceGroupDTO[]): WorkspaceDTO[] {
  const a = arrangeWorkspaces(workspaces, groups)
  return [...a.ungrouped, ...a.groups.flatMap((g) => g.items), ...a.archived]
}

/** The groups a group stands in and itself, from the top. */
function groupLine(groups: readonly WorkspaceGroupDTO[], id: string): WorkspaceGroupDTO[] {
  const out: WorkspaceGroupDTO[] = []
  for (let g = groups.find((x) => x.id === id); g && !out.includes(g); g = groups.find((x) => x.id === g!.parentId)) out.unshift(g)
  return out
}

/** "Contests / Done": a group named where the groups around it are not shown. '' for one we do not know. */
export const groupPath = (groups: readonly WorkspaceGroupDTO[], id: string | undefined) =>
  id ? groupLine(groups, id).map((g) => g.name).join(' / ') : ''

/** A group and every group inside it. */
export const groupsWithin = (groups: readonly WorkspaceGroupDTO[], id: string) =>
  new Set(groups.filter((g) => groupLine(groups, g.id).some((x) => x.id === id)).map((g) => g.id))

/** The groups directly inside one (null = at the top), in their order. */
export function groupsIn(groups: readonly WorkspaceGroupDTO[], parentId: string | null): string[] {
  const known = new Set(groups.map((g) => g.id))
  return groups.filter((g) => (g.parentId && known.has(g.parentId) ? g.parentId : null) === parentId).map((g) => g.id)
}

export interface SwitcherPart {
  group: WorkspaceGroupDTO
  depth: number
  open: boolean
  /** workspaces in it and in the groups inside it */
  count: number
  shown: WorkspaceDTO[]
  empty: boolean
}

/**
 * The groups as the switcher shows them. A folded one takes the groups inside it along; the open workspace still
 * shows under it, at whatever depth it is, so the check mark never disappears.
 */
export function switcherParts(groups: readonly ArrangedGroup[], openWs: string): SwitcherPart[] {
  const out: SwitcherPart[] = []
  let folded: SwitcherPart | null = null
  groups.forEach(({ group, depth, items }, i) => {
    if (folded && depth > folded.depth) {
      folded.shown.push(...items.filter((w) => w.id === openWs))
      return
    }
    let end = i + 1
    while (end < groups.length && groups[end].depth > depth) end++
    const open = !group.collapsed
    const part = {
      group,
      depth,
      open,
      count: groups.slice(i, end).reduce((n, g) => n + g.items.length, 0),
      shown: open ? items : items.filter((w) => w.id === openWs),
      empty: open && items.length === 0 && end === i + 1,
    }
    out.push(part)
    folded = open ? null : part
  })
  return out
}

/** True once the person made a group or archived something: only then does the switcher change shape. */
export function hasArrangement(workspaces: readonly WorkspaceDTO[], groups: readonly WorkspaceGroupDTO[]): boolean {
  return groups.length > 0 || workspaces.some((w) => w.listing?.archived)
}

/** The workspace to open when none is named: the last one used, else the first not archived. */
export function landingWorkspace(
  workspaces: readonly WorkspaceDTO[],
  groups: readonly WorkspaceGroupDTO[],
  last: string | null,
): WorkspaceDTO | undefined {
  const lastWs = workspaces.find((w) => w.id === last)
  if (lastWs) return lastWs
  const order = switcherOrder(workspaces, groups)
  return order.find((w) => !w.listing?.archived) ?? order[0]
}

/** Id of a heading in the organizer's list, where headings and workspaces stand in one order. '' is "no group". */
export const headingId = (groupId: string | null) => `heading:${groupId ?? ''}`
/** The group of a heading's id; null for the heading over the workspaces without a group, and for a workspace. */
export const groupOfHeading = (id: string | number) => (String(id).startsWith('heading:') ? String(id).slice('heading:'.length) || null : null)

/** Where a workspace dragged through that list ends up: the group of the heading above it, and the whole order there. null: as it was. */
export function dropInList(list: readonly string[], from: number, to: number): { groupId: string | null; ids: string[] } | null {
  const isHeading = (id: string) => id.startsWith('heading:')
  if (from < 0 || to < 0 || from === to || isHeading(list[from])) return null
  const next = moveId(list, from, to)
  // above the first heading: the start of the first part
  if (!isHeading(next[0])) next.splice(0, 2, next[1], next[0])
  let head = next.indexOf(list[from])
  while (!isHeading(next[head])) head--
  const end = next.findIndex((id, i) => i > head && isHeading(id))
  const ids = next.slice(head + 1, end < 0 ? undefined : end)
  const was = list.indexOf(next[head])
  if (ids.every((id, i) => list[was + 1 + i] === id) && (was + 1 + ids.length === list.length || isHeading(list[was + 1 + ids.length]))) return null
  return { groupId: next[head].slice('heading:'.length) || null, ids }
}

/** Moves one id inside an ordered id list (↑/↓ and drag), returning a new list. */
export function moveId(ids: readonly string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return [...ids]
  const next = [...ids]
  const [x] = next.splice(from, 1)
  next.splice(to, 0, x)
  return next
}
