import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { pages, users, workspaces } from './schema'

/**
 * Text coming in from outside, tied to one page or one section of it (docs/adr/2603-*, 2604-*).
 * Both kinds write as the owner who made the connection, with that person's rights at that moment.
 */

/** Incoming webhook: POST /api/in/:token appends the posted Markdown to the target. */
export const incomingHooks = pgTable(
  'incoming_hooks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** SHA-256 (hex) of the token; the URL with the token is shown once, on create and on rotation. */
    tokenHash: text('token_hash').notNull(),
    /** Last four characters of the token, for display. */
    tokenHint: text('token_hint').notNull(),
    pageId: uuid('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
    /** Heading block id of the target section; null = the end (or top) of the page. */
    blockId: text('block_id'),
    heading: text('heading'),
    position: text('position', { enum: ['bottom', 'top'] }).notNull().default('bottom'),
    /** '1' = put a line with the sender and time above each entry. */
    showMeta: text('show_meta', { enum: ['0', '1'] }).notNull().default('1'),
    enabled: text('enabled', { enum: ['0', '1'] }).notNull().default('1'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('incoming_hooks_token_idx').on(t.tokenHash), index('incoming_hooks_ws_idx').on(t.workspaceId), index('incoming_hooks_page_idx').on(t.pageId)],
)

/** Discord bot of a workspace. The operator makes the bot; the token is sealed like the Slack one (docs/adr/1111-*). */
export const discordIntegrations = pgTable('discord_integrations', {
  workspaceId: uuid('workspace_id').primaryKey().references(() => workspaces.id, { onDelete: 'cascade' }),
  botToken: text('bot_token').notNull(),
  botTokenHint: text('bot_token_hint').notNull(),
  botUserId: text('bot_user_id').notNull(),
  botName: text('bot_name'),
  enabled: text('enabled', { enum: ['0', '1'] }).notNull().default('1'),
  /** Set when Discord refused for good (token reset, Message Content intent off …): reading pauses until a save. */
  blockedReason: text('blocked_reason'),
  lastError: text('last_error'),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Discord channel → page (or section): new messages of the channel are written to the target. */
export const discordChannelLinks = pgTable(
  'discord_channel_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    guildId: text('guild_id'),
    channelId: text('channel_id').notNull(),
    channelName: text('channel_name'),
    pageId: uuid('page_id').notNull().references(() => pages.id, { onDelete: 'cascade' }),
    blockId: text('block_id'),
    heading: text('heading'),
    position: text('position', { enum: ['bottom', 'top'] }).notNull().default('bottom'),
    showMeta: text('show_meta', { enum: ['0', '1'] }).notNull().default('1'),
    enabled: text('enabled', { enum: ['0', '1'] }).notNull().default('1'),
    /** Newest message already handled; set to the channel's newest at link time, so history is not imported. */
    lastMessageId: text('last_message_id'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    lastError: text('last_error'),
    failureCount: integer('failure_count').notNull().default(0),
    createdBy: uuid('created_by').notNull().references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('discord_channel_links_ws_idx').on(t.workspaceId),
    index('discord_channel_links_page_idx').on(t.pageId),
    uniqueIndex('discord_channel_links_uq').on(t.workspaceId, t.channelId, t.pageId, sql`coalesce(${t.blockId}, '')`),
  ],
)

/** Messages already written, so none is written twice and an edit in Discord can find its blocks. Newest 200 per link. */
export const discordMessages = pgTable(
  'discord_messages',
  {
    linkId: uuid('link_id').notNull().references(() => discordChannelLinks.id, { onDelete: 'cascade' }),
    messageId: text('message_id').notNull(),
    /** 'claimed' before the page write, 'written' after it. */
    state: text('state', { enum: ['claimed', 'written'] }).notNull().default('claimed'),
    /** Ids of the blocks written for the message: string[] */
    blockIds: jsonb('block_ids').notNull().default(sql`'[]'::jsonb`),
    /** Discord's edited_timestamp that the page shows (null: never edited). */
    editedAt: timestamp('edited_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.linkId, t.messageId] })],
)
