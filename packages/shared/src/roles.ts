import { z } from 'zod'

/**
 * Roles of a workspace and the pages only some of them see (docs/adr/3012-*).
 * A role is a named group of members. It gives no right by itself; a page names the roles that may see it.
 */

export const MAX_ROLES = 100
export const ROLE_COLORS = ['gray', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
export type RoleColor = (typeof ROLE_COLORS)[number]

const roleName = z.string().trim().min(1).max(60)

export const createRoleSchema = z.object({ name: roleName, color: z.enum(ROLE_COLORS).nullable().optional() }).strict()
export type CreateRoleInput = z.infer<typeof createRoleSchema>

export const updateRoleSchema = z
  .object({ name: roleName.optional(), color: z.enum(ROLE_COLORS).nullable().optional() })
  .strict()
  .refine((v) => v.name !== undefined || v.color !== undefined, { message: 'Nothing to change' })
export type UpdateRoleInput = z.infer<typeof updateRoleSchema>

/** PUT /workspaces/:id/members/:userId/roles: all the roles the member has from now on. */
export const setMemberRolesSchema = z.object({ roleIds: z.array(z.uuid().toLowerCase()).max(MAX_ROLES) }).strict()

export interface RoleDTO {
  id: string
  name: string
  color: RoleColor | null
  /** Members who have it. */
  memberIds: string[]
  /** Pages whose own limit names it, among those the reader sees. */
  pages: { id: string; title: string }[]
}

/** PUT /pages/:id/limit. `roleIds`: only these roles see the page; null: no limit of its own. `drop`: a kept limit goes. */
export const setPageLimitSchema = z
  .object({ roleIds: z.array(z.uuid().toLowerCase()).min(1).max(MAX_ROLES).nullable().optional(), drop: z.uuid().toLowerCase().optional() })
  .strict()
  .refine((v) => (v.roleIds !== undefined) !== (v.drop !== undefined), { message: 'Give either roleIds or drop' })
export type SetPageLimitInput = z.infer<typeof setPageLimitSchema>

export interface PageLimitPersonDTO {
  id: string
  name: string
  guest: boolean
  /** An owner or admin of the workspace: sees every shared page. */
  manager: boolean
}

/** GET /pages/:id/limit */
export interface PageLimitDTO {
  pageId: string
  canManage: boolean
  /** The page's own limit; no roles left (they were deleted) = owners, admins and invited people only. */
  own: { roleIds: string[] } | null
  /** Limits the page brought along from places it was moved away from. */
  kept: { id: string; roleIds: string[] }[]
  /** Limits of the pages above it, nearest first. All have to let a person pass. */
  above: { pageId: string; title: string; roleIds: string[] }[]
  /** Everyone who sees the page now. */
  people: PageLimitPersonDTO[]
  /** For people with full access: addresses with an invitation to the page that is still waiting. */
  invited?: string[]
}

/** POST /pages/:id/limit/preview: what the same PUT would do. */
export interface LimitChangeDTO {
  lose: PageLimitPersonDTO[]
  gain: PageLimitPersonDTO[]
  /** Everyone who would see the page. */
  people: PageLimitPersonDTO[]
  /** Addresses with an invitation to the page that is still waiting: they see it once they accept. */
  invited: string[]
  /** Addresses whose invitation goes with a limit: whoever sent it does not have full access to the page. */
  withdrawn: string[]
  /** Public links (pages and forms) on the page and under it. A limit turns them off. */
  links: number
  /** Charts on other published pages that take data from the page or something under it. A limit takes it out of them. */
  charts: number
  /** The page is shown in a folder that is on the web; a limited page is not. */
  inPublicFolder: boolean
  /** No page of the workspace is limited yet. */
  first: boolean
  /** The person asking would no longer see the page: such a change is refused. */
  losesYou: boolean
}
