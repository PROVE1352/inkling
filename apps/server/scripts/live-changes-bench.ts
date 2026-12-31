// What the watch for changes costs (docs/adr/3125-*): a look when nothing was committed, and one after a write, for a team that is
// online. Prints milliseconds per look, and leaves its workspace behind: use a database made for it. No sockets: the connections are stand-ins.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx scripts/live-changes-bench.ts [pages=10000] [people=15] [open=15]
process.env.APP_URL ||= 'https://notes.example.com'
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'

const [PAGES, PEOPLE, OPEN] = [10_000, 15, 15].map((d, i) => Number(process.argv[2 + i] ?? d))
const { db, closeDb } = await import('../src/db/index')
const h = await import('../src/mcpTools/testHarness')
const { registerHocuspocus } = await import('../src/liveConnections')
const live = await import('../src/liveChanges')

const people = await Promise.all(Array.from({ length: PEOPLE }, (_, i) => h.makeUser(`P${i}`)))
const ws = (await h.makeWorkspace(people[0], people.slice(1))).id
await db.execute(sql`
  INSERT INTO pages (workspace_id, kind, title, created_by, sort_order, scope)
  SELECT ${ws}, 'doc', 'Page number ' || g, ${people[0].id}, g, 'shared' FROM generate_series(1, ${PAGES}::int) g`)
const ids = ((await db.execute(sql`SELECT id FROM pages WHERE workspace_id = ${ws} ORDER BY sort_order LIMIT ${OPEN}`)) as unknown as { id: string }[]).map((r) => r.id)
await db.execute(sql`
  WITH t AS (SELECT gen_random_uuid() AS id, p.id AS page, u.id AS person FROM pages p JOIN users u ON u.id = ANY(${`{${people.map((p) => p.id).join(',')}}`}::uuid[])
              WHERE p.workspace_id = ${ws} AND p.sort_order <= 300),
  c AS (INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body) SELECT id, page, 'b', id, person, repeat('word ', 30) FROM t RETURNING id, page_id, author_id),
  f AS (INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) SELECT author_id, id, page_id, ${ws}, 'auto' FROM c)
  INSERT INTO notifications (user_id, type, page_id, comment_id) SELECT author_id, 'comment', page_id, id FROM c`)
await db.execute(sql`
  INSERT INTO page_changes (workspace_id, page_id, scope, kind, anchor, actor_id, changed_at)
  SELECT ${ws}, p, 'shared', 'edited', 'a' || g, ${people[0].id}, now() - g * interval '1 minute' FROM unnest(${`{${ids.join(',')}}`}::uuid[]) p, generate_series(1, 500) g`)
await db.execute(sql`ANALYZE`)

const conn = () => ({ context: {}, sendStateless: () => {} })
const documents = new Map([...ids, ...people.map((p) => `inbox:${p.id}`)].map((n) => [n, { getConnections: () => [conn()] }]))
registerHocuspocus({ documents } as never)
live.startLiveChanges()
for (const n of documents.keys()) live.liveConnected(n, conn())
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
await wait(3_000)
Object.assign(live.liveStats, { looks: 0, quietLooks: 0, told: 0, lookMs: 0, quietMs: 0 })
await wait(20_000)
const quiet = { ...live.liveStats }
Object.assign(live.liveStats, { looks: 0, quietLooks: 0, told: 0, lookMs: 0, quietMs: 0 })
for (let i = 0; i < 25; i++) {
  const id = randomUUID()
  if (i % 2) await db.execute(sql`UPDATE pages SET updated_at = now() WHERE id = ${ids[i % OPEN]}`)
  else await db.execute(sql`INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body) VALUES (${id}, ${ids[i % OPEN]}, 'b', ${id}, ${people[0].id}, 'hello')`)
  await wait(1_050)
}
const busy = { ...live.liveStats }
live.stopLiveChanges()
const ms = (n: number) => Math.round(n * 100) / 100
console.log(JSON.stringify({ pages: PAGES, people: PEOPLE, open: OPEN,
  quiet: { looks: quiet.looks + quiet.quietLooks, msEach: ms((quiet.quietMs) / Math.max(1, quiet.looks + quiet.quietLooks)) },
  afterAWrite: { looks: busy.looks, msEach: ms(busy.lookMs / Math.max(1, busy.looks)), messages: busy.told } }))
await closeDb()
