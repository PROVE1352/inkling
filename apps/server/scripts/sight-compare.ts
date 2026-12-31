/**
 * The same database read by two versions of the code (docs/adr/3010-*). Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/world npx tsx scripts/sight-compare.ts make  > world.json   # a migrated empty database
 *   # copy the database once for each version (CREATE DATABASE a TEMPLATE world), then in each tree:
 *   DATABASE_URL=postgres://…/a npx tsx scripts/sight-compare.ts read world.json > a.txt
 *   diff a.txt b.txt   # lists without an order of their own may come in another one
 *   # `read world.json rest` leaves the routes out
 *
 * `read` asks every reading route and tool as owner, admin, two members, guest, outsider, API token, MCP
 * connection and without signing in, and sends an event about every page to everyone and prints whose bell it reached.
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-sight`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'all'
import { readFileSync } from 'node:fs'
export {}

const kit = await import('../src/sweepKit')
const h = await import('../src/mcpTools/testHarness')
const { db, closeDb } = await import('../src/db/index')
const { sql } = await import('drizzle-orm')
const apps = await kit.sweepApps()

if (process.argv[2] === 'make') {
  console.log(JSON.stringify(await kit.makeWorld(apps)))
} else {
  const w = JSON.parse(readFileSync(process.argv[3], 'utf8')) as Awaited<ReturnType<typeof kit.makeWorld>>
  const start = Date.now()
  // what is about this very moment, not about the data
  const still = (s: string) =>
    s
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|\+00(:00)?)?/g, (x) => (Date.parse(x.includes('T') ? x : x.replace(' ', 'T')) > start - 60_000 ? '<now>' : x))
      .replace(/"(ms|tookMs|elapsedMs)":[\d.]+/g, '"$1":0')
      .replace(/"(cursor|next|serverTime|generatedAt)":"[^"]*"/g, '"$1":"-"')
      .replace(/\b\d+ ?(s|m|min|h) ago\b/g, 'ago')
      .replace(/((?:cursor|next since): )[\w-]+/g, '$1-')
  if (process.argv[4] !== 'rest') for (const v of kit.VIEWERS) {
    for await (const a of kit.reads(apps, w, v)) console.log(`${v} | ${a.what} | ${a.status} | ${still(a.text)}`.replace(/\n/g, '\\n'))
  }
  const m = await h.connectMcp(apps.app, w.people.member, w.mcp, { user: { ...w.people.member, via: 'Reader' } })
  for (const [name, args] of kit.toolCalls(w)) console.log(`tool ${name} ${JSON.stringify(args)} | ${still((await m.tool(name, args)).text)}`.replace(/\n/g, '\\n'))
  await m.close()
  // ways that run without a request
  const { notify, flushNotifications } = await import('../src/notify/engine')
  await db.execute(sql`DELETE FROM notifications`)
  const everyone = Object.values(w.people).map((u) => u.id)
  for (const k of kit.KEYS) notify({ workspaceId: w.ws, pageId: w.id[k], actorId: null, via: null, recipients: everyone.map((userId) => ({ userId, kind: 'comment_mention', reason: 'direct' })), excerpt: k })
  await flushNotifications()
  const names = new Map(Object.entries(w.people).map(([k, u]) => [u.id, k]))
  const told = (await db.execute(sql`SELECT user_id AS u, excerpt AS e FROM notifications ORDER BY excerpt, user_id`)) as unknown as { u: string; e: string }[]
  for (const t of told) console.log(`bell ${t.e} -> ${names.get(t.u)}`)
}
await (await import('../src/collab')).destroyCollab()
await apps.close()
await closeDb()
process.exit(0)
