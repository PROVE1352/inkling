import { sql } from 'drizzle-orm'
import { doublePrecision, foreignKey, index, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { pages, users, workspaceMembers, workspaces } from './schema'

/**
 * Roles of a workspace (docs/adr/3012-*): a role is a named group of members and gives no right by itself.
 * Owners and admins make them and give them to members.
 */
export const workspaceRoles = pgTable(
  'workspace_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    color: text('color'),
    /** Order of the list. It has no meaning beyond the screen: no role stands above another. */
    sortOrder: doublePrecision('sort_order').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('workspace_roles_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    unique('workspace_roles_id_ws_uq').on(t.id, t.workspaceId),
  ],
)

/** Who has a role. The keys hold the row to the role's workspace and to the membership: leaving takes it along. */
export const workspaceRoleMembers = pgTable(
  'workspace_role_members',
  {
    roleId: uuid('role_id').notNull(),
    userId: uuid('user_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    givenBy: uuid('given_by').references(() => users.id, { onDelete: 'set null' }),
    givenAt: timestamp('given_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roleId] }),
    index('workspace_role_members_role_idx').on(t.roleId),
    foreignKey({ name: 'workspace_role_members_role_fk', columns: [t.roleId, t.workspaceId], foreignColumns: [workspaceRoles.id, workspaceRoles.workspaceId] }).onDelete('cascade'),
    foreignKey({ name: 'workspace_role_members_member_fk', columns: [t.workspaceId, t.userId], foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId] }).onDelete('cascade'),
  ],
)

/**
 * A page that only some roles see, with everything under it (docs/adr/3012-*). Someone passes a limit who has
 * one of its roles, or was invited to that very page. Every limit from the page up to the top has to let them pass.
 *
 *   own   what a person set on the page; at most one
 *   kept  what limited the page at a place it was moved away from (docs/adr/3014-*)
 *
 * A limit without roles lets nobody but owners, admins and invited people pass: deleting a role opens nothing.
 */
export const pageLimits = pgTable(
  'page_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    origin: text('origin', { enum: ['own', 'kept'] }).notNull().default('own'),
    setBy: uuid('set_by').references(() => users.id, { onDelete: 'set null' }),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    uniqueIndex('page_limits_own_uq').on(t.pageId).where(sql`${t.origin} = 'own'`),
    index('page_limits_page_idx').on(t.pageId),
    index('page_limits_ws_idx').on(t.workspaceId),
  ],
)

export const pageLimitRoles = pgTable(
  'page_limit_roles',
  {
    limitId: uuid('limit_id')
      .notNull()
      .references(() => pageLimits.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => workspaceRoles.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.limitId, t.roleId] }), index('page_limit_roles_role_idx').on(t.roleId)],
)
