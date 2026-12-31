import { index, pgTable, primaryKey, timestamp, uuid } from 'drizzle-orm/pg-core'
import { pages, users } from './schema'

/**
 * When a person last looked at a closed goal of their own agents (docs/adr/3163-*). Only that person's screen reads it: nobody is told
 * who has looked at what. A row goes with the goal and with the account.
 */
export const runSeen = pgTable(
  'run_seen',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pageId: uuid('page_id')
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] }), index('run_seen_page_idx').on(t.pageId)],
)
