import { sql } from 'drizzle-orm'
import { boolean, check, index, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { AiFormat, AiHeading, AiLevel } from '@inkling/shared'
import { pages, users, workspaces } from './schema'

/**
 * What a role may do on a page and everything under it (docs/adr/2760-*, 2768-*). Today the only role is 'ai'
 * (every bearer request); the roles of people get their own names in the same rows later.
 *
 * Each row is one limit by one author; what applies is what all of them allow together, over the page's own rows,
 * those of its section and the same for every page above (aiRules.ts). Nothing is overwritten by something stricter.
 *
 *   layer 'person'  chosen by a person in the browser
 *   layer 'ai'      set by a connection, and only when it takes something away
 *   layer 'kept'    what limited the page at a place it was moved from (docs/adr/2762-*)
 *
 * slot 'section' belongs to the page that carries a sidebar divider and holds for the pages page_sections points to it.
 * No row = nothing is limited here.
 */
export const pageRoleAccess = pgTable(
  'page_role_access',
  {
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    slot: text('slot', { enum: ['page', 'section'] }).notNull().default('page'),
    layer: text('layer', { enum: ['person', 'ai', 'kept'] }).notNull().default('person'),
    /** Who set it. No foreign key: an author who left still is someone else, and the limit stays. */
    setBy: uuid('set_by').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    level: text('level').$type<AiLevel>().notNull(),
    /** Only with level 'append': what may be added. */
    format: text('format').$type<AiFormat>().notNull().default('free'),
    /** Only with format 'template': the headings, copied when the format was set. */
    headings: jsonb('headings').$type<AiHeading[] | null>(),
    /** The exception: limits from above other than 'none' do not count here and below. Only a person makes one. */
    opens: boolean('opens').notNull().default(false),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.pageId, t.role, t.slot, t.layer, t.setBy] }),
    index('page_role_access_ws_idx').on(t.workspaceId, t.role, t.slot),
    // the roots of what a role does not see: probed by every bearer request
    index('page_role_access_hidden_idx').on(t.workspaceId, t.role).where(sql`${t.level} = 'none'`),
    check('page_role_access_level_ck', sql`${t.level} IN ('none','read','append','suggest','edit')`),
    check('page_role_access_format_ck', sql`${t.format} IN ('free','dated','list','template') AND (${t.format} = 'free' OR ${t.level} = 'append')`),
    check('page_role_access_opens_ck', sql`NOT ${t.opens} OR (${t.layer} = 'person' AND ${t.level} <> 'none')`),
  ],
)

/**
 * The divider a page stands under in the sidebar, kept only for dividers that carry a limit (docs/adr/2768-*).
 * Written by triggers of migration 0068 for new pages and new parents, and by aiSections.ts for the list's order.
 */
export const pageSections = pgTable(
  'page_sections',
  {
    pageId: uuid('page_id')
      .primaryKey()
      .references(() => pages.id, { onDelete: 'cascade' }),
    headId: uuid('head_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
  },
  (t) => [index('page_sections_head_idx').on(t.headId)],
)

/**
 * Pages that were hidden from a role when they were deleted for good: rows of the change log outlive
 * the page, and would otherwise show again once the page (and its level) is gone (docs/adr/2761-*).
 */
export const pageRoleHiddenGone = pgTable(
  'page_role_hidden_gone',
  {
    pageId: uuid('page_id').notNull(),
    role: text('role').notNull(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    goneAt: timestamp('gone_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.role] }), index('page_role_hidden_gone_ws_idx').on(t.workspaceId, t.role)],
)

/** A connection asked for more than it has; a person decides (docs/adr/2763-*). */
export const aiAccessRequests = pgTable(
  'ai_access_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    slot: text('slot', { enum: ['page', 'section'] }).notNull().default('page'),
    /** null = back to what the page inherits */
    level: text('level').$type<AiLevel | null>(),
    format: text('format').$type<AiFormat>().notNull().default('free'),
    headings: jsonb('headings').$type<AiHeading[] | null>(),
    status: text('status', { enum: ['open', 'accepted', 'rejected', 'superseded'] }).notNull().default('open'),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'cascade' }),
    /** Name of the connection that asked (its client, or the API token's name). */
    via: text('via'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedBy: uuid('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('ai_access_requests_open_uq').on(t.pageId, t.slot).where(sql`${t.status} = 'open'`),
    index('ai_access_requests_ws_idx').on(t.workspaceId, t.status),
  ],
)
