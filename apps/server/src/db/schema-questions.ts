import { sql } from 'drizzle-orm'
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { comments, users } from './schema'

/**
 * Questions of agent connections (docs/adr/3070-* .. 3074-*): the first comment of a thread, asked of the
 * connection's own person, with up to four answers to pick from.
 *
 * - `connection`: 'grant:<id>' / 'token:<id>', not a foreign key (as everywhere, docs/adr/1863-*): the answer goes
 *   to its inbox while it is live, else to the person.
 * - Open = `answer_id` is null and the thread is there and not resolved. There is no state column: a deleted answer
 *   opens the question again, and two answers cannot both set `answer_id` (one row, `WHERE answer_id IS NULL`).
 * - Its page is the thread's (`comments.page_id`), which a split of the page moves.
 * - The row outlives a deleted thread (`thread_id` null) for as long as the daily limit counts it: asking, deleting
 *   and asking again is asking twice. Housekeeping removes it after two days.
 */
export const commentQuestions = pgTable(
  'comment_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The thread's first comment. */
    threadId: uuid('thread_id').references(() => comments.id, { onDelete: 'set null' }),
    /** The person asked: whose connection it is. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connection: text('connection').notNull(),
    /** Name of the app or token when it asked. */
    client: text('client'),
    options: jsonb('options').$type<string[]>().notNull().default([]),
    /** Members the question names with @ (docs/adr/2912-*): their reply is an answer too. */
    others: uuid('others').array().notNull().default(sql`'{}'::uuid[]`),
    answerId: uuid('answer_id').references(() => comments.id, { onDelete: 'set null' }),
    /** The option picked; null = answered in words. */
    choice: integer('choice'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('comment_questions_thread_key').on(t.threadId),
    // the limits of one connection
    index('comment_questions_connection_idx').on(t.connection, t.createdAt),
    // what waits for one person
    index('comment_questions_open_user_idx').on(t.userId).where(sql`answer_id IS NULL`),
    index('comment_questions_open_others_idx').using('gin', t.others).where(sql`answer_id IS NULL`),
    index('comment_questions_answer_idx').on(t.answerId).where(sql`answer_id IS NOT NULL`),
  ],
)
