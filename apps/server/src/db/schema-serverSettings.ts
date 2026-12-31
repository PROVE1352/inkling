import { bigserial, boolean, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { users } from './schema'

/**
 * Server settings made on the admin screen (docs/adr/3210-*), one row per setting that was ever changed there. `name` is
 * the environment variable, `value` the text it would have; null = back at the default (the row stays for its `rev`).
 * A secret is kept in `sealed` (secretBox.ts), never in `value`. Names in lower case are the app's own notes, not settings.
 */
export const serverSettings = pgTable('server_settings', {
  name: text('name').primaryKey(),
  value: text('value'),
  sealed: text('sealed'),
  /** One more with every change: a save names the one it saw. */
  rev: integer('rev').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
})

/** Who changed which setting from what to what. Of a secret only that it changed. Never deleted. */
export const serverSettingChanges = pgTable(
  'server_setting_changes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull(),
    before: text('before'),
    after: text('after'),
    secret: boolean('secret').notNull().default(false),
    undo: boolean('undo').notNull().default(false),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    by: uuid('by').references(() => users.id, { onDelete: 'set null' }),
  },
  // the foreign key's lookup when an account is deleted
  (t) => [index('server_setting_changes_by_idx').on(t.by)],
)
