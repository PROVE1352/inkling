// Cost of the AI access check for a connection when nothing is hidden (docs/adr/2760-*): page list, search, find_context,
// list_pages and an outline in a workspace of 2,000 pages. Run it on two builds in turn and compare the medians.
// Run: cd apps/server && DATABASE_URL=<scratch database> npx tsx scripts/ai-access-bench.ts   (N= rounds, default 40; HIDE=1 hides 100 pages and what is under them)
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-ai-bench`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
const h = await import('../src/mcpTools/testHarness')
const { db, closeDb } = await import('../src/db/index')
const { sql } = await import('drizzle-orm')
const { createApiToken } = await import('../src/apiTokens')
const app = await h.buildTestApp()
let [u] = (await db.execute(sql`SELECT u.id, w.id AS ws FROM users u JOIN workspaces w ON w.name = 'bench-ws' JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = u.id LIMIT 1`)) as any[]
if (!u) {
  const k = await h.makeUser('Bench')
  const ws = await h.makeWorkspace(k)
  await db.execute(sql`UPDATE workspaces SET name = 'bench-ws' WHERE id = ${ws.id}`)
  await db.execute(sql`INSERT INTO pages (workspace_id, title, sort_order, created_by, kind, scope) SELECT ${ws.id}, 'Topic ' || g, g * 1000, ${k.id}, 'doc', 'shared' FROM generate_series(1, 200) g`)
  await db.execute(sql`INSERT INTO pages (workspace_id, title, sort_order, created_by, kind, scope, parent_id) SELECT ${ws.id}, 'Note ' || row_number() over () || ' of ' || p.title, g * 1000, ${k.id}, 'doc', 'shared', p.id FROM pages p, generate_series(1, 9) g WHERE p.workspace_id = ${ws.id}`)
  await db.execute(sql`INSERT INTO page_texts (page_id, text) SELECT id, title || ' about garden budget and travel plan ' || md5(id::text) FROM pages WHERE workspace_id = ${ws.id} ON CONFLICT DO NOTHING`)
  const { reindexPageChunks } = await import('../src/context/chunkIndex')
  const ids = (await db.execute(sql`SELECT id, title FROM pages WHERE workspace_id = ${ws.id}`)) as any[]
  for (const p of ids) await reindexPageChunks(p.id, [{ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: p.title, styles: {} }] }, { type: 'paragraph', content: [{ type: 'text', text: `garden budget and travel plan of ${p.title}`, styles: {} }] }] as never)
  await db.execute(sql`ANALYZE`)
  u = { id: k.id, ws: ws.id }
}
await db.execute(sql`DELETE FROM page_role_access WHERE workspace_id = ${u.ws}`)
if (process.env.HIDE) await db.execute(sql`INSERT INTO page_role_access (page_id, role, slot, layer, set_by, workspace_id, level) SELECT id, 'ai', 'page', 'person', ${u.id}, ${u.ws}, 'none' FROM pages WHERE workspace_id = ${u.ws} AND title LIKE 'Topic 1%' LIMIT 100`)
const token = (await createApiToken(u.id, { name: 'b', expiresInDays: null, access: 'write', range: { kind: 'all' } })).secret
const user = { id: u.id, name: 'Bench', email: 'b@example.com' } as any
const mcp = await h.connectMcp(app, user, await h.mintToken(user), { user: { ...user, via: 'B' } })
let n = 0
const get = async (url: string) => { const r = await app.inject({ method: 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${token}` } }); if (r.statusCode !== 200) throw new Error(url + r.body) }
const tool = async (name: string, a: any) => { const r = await mcp.tool(name, a); if (r.isError) throw new Error(r.text) }
const cases: Record<string, () => Promise<void>> = {
  'page list (REST)': () => get(`/workspaces/${u.ws}/pages`),
  'search (REST)': () => get(`/search?q=travel%20${n++ % 97}`),
  'find_context (MCP)': () => tool('find_context', { query: `garden budget ${n++ % 97} ${process.pid}`, workspaceId: u.ws }),
  'list_pages (MCP)': () => tool('list_pages', { workspaceId: u.ws }),
  'outline (REST)': () => get(`/pages/${first}/outline`),
}
const first = ((await db.execute(sql`SELECT id FROM pages WHERE workspace_id = ${u.ws} AND title LIKE 'Topic 2%' LIMIT 1`)) as any[])[0].id
const N = Number(process.env.N ?? 40)
const out: Record<string, number[]> = {}
for (const f of Object.values(cases)) for (let i = 0; i < 5; i++) await f()
for (let i = 0; i < N; i++) for (const [k, f] of Object.entries(cases)) { const t = performance.now(); await f(); (out[k] ??= []).push(performance.now() - t) }
for (const [k, v] of Object.entries(out)) { v.sort((a, b) => a - b); console.log(k, 'median', v[v.length >> 1].toFixed(2), 'p90', v[Math.floor(v.length * 0.9)].toFixed(2)) }
await mcp.close(); await app.close(); await closeDb(); process.exit(0)
