import { z } from 'zod'

// A person's own arrangement of their workspace list (docs/adr/2300-*): named groups ("Contests",
// "Classes") and archived workspaces. Per person, never shared, never a permission (docs/adr/2302-*).
// Browser sessions change it (PATCH/PUT/POST/DELETE /api/me/…); agents only read its effect.

/** Groups per person; far above what a switcher can show, small enough to keep every list cheap. */
export const WORKSPACE_GROUPS_MAX = 50
/** Levels of groups: one at the top, one inside it, and one inside that (docs/adr/3171-*). */
export const WORKSPACE_GROUP_DEPTH_MAX = 3
/** Longest group name (characters after trimming). */
export const WORKSPACE_GROUP_NAME_MAX = 40
/** Longest id list one reorder call accepts. */
export const WORKSPACE_ORDER_MAX_IDS = 500

export const workspaceGroupNameSchema = z.string().trim().min(1).max(WORKSPACE_GROUP_NAME_MAX)

/** POST /me/workspace-groups — at the top, or as the last one inside `parentId`. */
export const createWorkspaceGroupSchema = z.object({ name: workspaceGroupNameSchema, parentId: z.uuid().toLowerCase().nullable().optional() })

/** PATCH /me/workspace-groups/:id — rename and/or fold. */
export const updateWorkspaceGroupSchema = z
  .object({ name: workspaceGroupNameSchema.optional(), collapsed: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.collapsed !== undefined, 'Nothing to change')

/**
 * PUT /me/workspace-groups/order — the groups in the new order. With `parentId` (null = the top) the listed groups join
 * that one in this order, each with what is inside it; without it every group stays where it is (a tab from before 0.42).
 */
export const workspaceGroupOrderSchema = z.object({
  ids: z.array(z.uuid().toLowerCase()).max(WORKSPACE_GROUPS_MAX).transform((ids) => [...new Set(ids)]),
  parentId: z.uuid().toLowerCase().nullable().optional(),
})

/** POST /me/workspace-groups/:id/archive — archive (or bring back) every workspace in the group and in the groups inside it. */
export const workspaceGroupArchiveSchema = z.object({ archived: z.boolean() })

/** PATCH /me/workspaces/:id/listing — archive/unarchive, move to a group (null = no group, at its end). */
export const workspaceListingPatchSchema = z
  .object({ archived: z.boolean().optional(), groupId: z.uuid().toLowerCase().nullable().optional() })
  .refine((v) => v.archived !== undefined || v.groupId !== undefined, 'Nothing to change')

/**
 * PUT /me/workspace-order — the workspaces of one group (or the ungrouped ones, groupId null) in
 * order. Listed workspaces join that group at those positions (a drag across groups is one call).
 */
export const workspaceOrderSchema = z.object({
  groupId: z.uuid().toLowerCase().nullable(),
  ids: z.array(z.uuid().toLowerCase()).max(WORKSPACE_ORDER_MAX_IDS).transform((ids) => [...new Set(ids)]),
})

export type CreateWorkspaceGroupInput = z.input<typeof createWorkspaceGroupSchema>
export type UpdateWorkspaceGroupInput = z.input<typeof updateWorkspaceGroupSchema>
export type WorkspaceListingPatchInput = z.input<typeof workspaceListingPatchSchema>
export type WorkspaceOrderInput = z.input<typeof workspaceOrderSchema>

/** One group of the person's list (GET /me/workspace-groups, in the person's order: each group before the ones inside it). */
export interface WorkspaceGroupDTO {
  id: string
  name: string
  collapsed: boolean
  /** The group it stands in; absent at the top. */
  parentId?: string
}

/**
 * The caller's own arrangement of one workspace, on WorkspaceDTO.listing (GET /workspaces). Absent
 * when the person never touched it; each field only when set.
 */
export interface WorkspaceListingDTO {
  archived?: true
  groupId?: string
  /** The group's name (list_workspaces prints it, or `groupPath`). */
  group?: string
  /** Only for a group inside another one: the names from the top, "Contests / Done". */
  groupPath?: string
  /** Order inside its group, or among the ungrouped ones. */
  position?: number
}

type GroupNode = { id: string; parentId?: string | null }

/**
 * Groups in the order a list shows them, each before the ones inside it, with their depth (0 = top). Order among the
 * groups of one parent is the order they came in. A parent that is not in the list counts as none, and nothing is ever
 * left out: groups that hold each other (the server lets nobody make that) show at the top.
 */
export function groupTree<G extends GroupNode>(groups: readonly G[]): { group: G; depth: number }[] {
  const known = new Set(groups.map((g) => g.id))
  const inside = new Map<string | null, G[]>()
  for (const g of groups) {
    const p = g.parentId && known.has(g.parentId) ? g.parentId : null
    inside.set(p, [...(inside.get(p) ?? []), g])
  }
  const out: { group: G; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (list: readonly G[], depth: number) => {
    for (const g of list) {
      if (seen.has(g.id)) continue
      seen.add(g.id)
      out.push({ group: g, depth })
      walk(inside.get(g.id) ?? [], depth + 1)
    }
  }
  walk(inside.get(null) ?? [], 0)
  for (const g of groups) walk([g], 0)
  return out
}

/**
 * The person's groups after `ids` were put inside `parentId` (null = the top; undefined = every group stays in its own),
 * in that order and before the others there. What is inside a group moves with it. In list order, or why not:
 * a group is not theirs, it would be inside itself, or it would be too deep. The server and the open screen both use this.
 */
export function placeGroups<G extends GroupNode>(
  groups: readonly G[],
  parentId: string | null | undefined,
  ids: readonly string[],
): G[] | 'missing' | 'loop' | 'depth' {
  const byId = new Map(groups.map((g) => [g.id, g]))
  if ((parentId && !byId.has(parentId)) || ids.some((id) => !byId.has(id))) return 'missing'
  const listed = new Set(ids)
  const put = (g: G): G => (parentId === undefined ? g : { ...g, parentId: parentId ?? undefined })
  const next = [...[...listed].map((id) => put(byId.get(id)!)), ...groupTree(groups).map((g) => g.group).filter((g) => !listed.has(g.id))]
  const parentOf = new Map(next.map((g) => [g.id, g.parentId ?? null]))
  for (const g of next) {
    const above = new Set([g.id])
    for (let up = parentOf.get(g.id) ?? null; up; up = parentOf.get(up) ?? null) {
      if (above.has(up)) return 'loop'
      above.add(up)
    }
    if (above.size > WORKSPACE_GROUP_DEPTH_MAX) return 'depth'
  }
  return groupTree(next).map((g) => g.group)
}
