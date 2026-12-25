// What AI access levels cost where pages change (docs/adr/2768-*): a list of 2,000 pages with a section, 300 pages added by one
// import, 10,000 rows that get another parent, and list_pages of a connection.
// Run: cd apps/server && DATABASE_URL=<scratch database> npx tsx scripts/ai-access-writes-bench.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-ai-bench`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
const h = await import('../src/mcpTools/testHarness')
const { db, closeDb } = await import('../src/db/index')
const { sql } = await import('drizzle-orm')
const app = await h.buildTestApp()
let kim: any, ws: string, token: string
const as = (method: string, url: string, payload?: unknown) => app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: kim.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
const api = (method: string, url: string, payload?: unknown) => app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) })
const ok = async (r: any) => { const x = await r; if (x.statusCode >= 300) throw new Error(`${x.statusCode} ${x.body.slice(0, 300)}`); return x.body ? x.json() : null }
const page = async (title: string, parentId: string | null = null, w = ws) => (await ok(as('POST', '/pages', { workspaceId: w, title, ...(parentId ? { parentId } : {}) }))).page.id as string
const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const t = async (what: string, fn: (i: number) => Promise<any>, n = 9) => { const xs: number[] = []; for (let i = 0; i < n; i++) { const a = performance.now(); await ok(fn(i)); xs.push(performance.now() - a) } console.log(`${what}: ${med(xs).toFixed(1)} ms (min ${Math.min(...xs).toFixed(1)}, max ${Math.max(...xs).toFixed(1)})`) }
kim = await h.makeUser('Kim'); ws = (await h.makeWorkspace(kim, [])).id
token = (await ok(as('POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret
const fill = async (root: string, n: number, w = ws) => {
  await db.execute(sql`INSERT INTO pages (workspace_id, parent_id, kind, scope, title, sort_order, created_by) SELECT ${w}, ${root}, 'doc', 'shared', 'p' || g, g * 1000, ${kim.id} FROM generate_series(1, ${sql.raw(String(n))}) g`)
  return ((await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${root} ORDER BY sort_order`)) as any).map((r: any) => r.id) as string[]
}
// 2000 pages
{
  const root = await page('Big'); const ids = await fill(root, 2000)
  await db.execute(sql`ANALYZE pages`)
  const all = async (tag: string) => {
    await t(`${tag}, new page`, () => as('POST', '/pages', { workspaceId: ws, title: 'n', parentId: root }))
    await t(`${tag}, rename`, (i) => as('PATCH', `/pages/${ids[1000 + i]}`, { title: `renamed ${tag} ${i}` }))
    if (!tag.startsWith('by title')) await t(`${tag}, drag`, (i) => as('PATCH', `/pages/${ids[1500]}`, { sortOrder: 1200500 + i * 1000 }))
  }
  await all('warm up'); await all('no section')
  await ok(as('PUT', `/pages/${ids[0]}/divider`, { on: true }))
  await t('section level set the first time', () => as('PUT', `/pages/${ids[0]}/ai-access`, { target: 'section', level: 'append' }), 1)
  await all('section append')
  await t('section level changed', (i) => as('PUT', `/pages/${ids[0]}/ai-access`, { target: 'section', level: i % 2 ? 'append' : 'none' }))
  await t('section preview', () => as('GET', `/pages/${ids[0]}/ai-access/preview?target=section&level=edit`))
  await t('page list as a person', () => as('GET', `/workspaces/${ws}/pages`))
  await t('section level cleared and set', (i) => as('PUT', `/pages/${ids[0]}/ai-access`, { target: 'section', level: i % 2 ? 'read' : null }))
  await ok(as('PUT', `/pages/${ids[0]}/ai-access`, { target: 'section', level: 'read' }))
  await t('divider moved half way', (i) => as('PUT', `/pages/${i % 2 ? ids[0] : ids[1000]}/divider`, { on: true, from: i % 2 ? ids[1000] : ids[0] }))
  await ok(as('PUT', `/pages/${root}/child-sort`, { childSort: 'title' }))
  await all('by title, section read')
}
// 300 imported
{
  const sections = async (on: boolean) => {
    const w = (await h.makeWorkspace(kim, [])).id
    const root = await page('Imp', null, w); const ids = await fill(root, 2000, w)
    if (on) { await ok(as('PUT', `/pages/${ids[0]}/divider`, { on: true })); await ok(as('PUT', `/pages/${ids[0]}/ai-access`, { target: 'section', level: 'read' })) }
    return { w, root }
  }
  const { settleCreated } = await import('../src/aiAccess')
  const { withTreeLock } = await import('../src/pageTree')
  for (const on of [false, true, false, true]) {
    const { w, root } = await sections(on)
    const a = performance.now()
    await withTreeLock(w, async (tx) => {
      const made: string[] = []
      for (let i = 0; i < 300; i++) { const [r] = (await tx.execute(sql`INSERT INTO pages (workspace_id, parent_id, kind, scope, title, sort_order, created_by) VALUES (${w}, ${root}, 'doc', 'shared', ${'i' + i}, ${3e6 + i * 1000}, ${kim.id}) RETURNING id`)) as any; made.push(r.id) }
      await settleCreated(tx, made)
    })
    console.log(`300 pages in one import, ${on ? 'section' : 'no section'}: ${(performance.now() - a).toFixed(0)} ms`)
  }
}
// 10000 rows get another parent
{
  for (const how of ['nothing set', 'one level elsewhere', 'the old parent limited']) {
    const w = (await h.makeWorkspace(kim, [])).id
    const [a, b, c] = [await page('A', null, w), await page('B', null, w), await page('C', null, w)]
    await fill(a, 10000, w)
    if (how !== 'nothing set') await ok(as('PUT', `/pages/${how === 'one level elsewhere' ? c : a}/ai-access`, { level: 'read' }))
    const s = performance.now()
    await db.transaction(async (tx) => { await tx.execute(sql`SET LOCAL statement_timeout = 0`); await tx.execute(sql`UPDATE pages SET parent_id = ${b} WHERE parent_id = ${a}`) })
    console.log(`10000 rows to another parent, ${how}: ${(performance.now() - s).toFixed(0)} ms`)
  }
}
// reads with levels
{
  const w = (await h.makeWorkspace(kim, [])).id
  const root = await page('R', null, w); const ids = await fill(root, 2000, w)
  await t('list_pages by a connection, nothing set', () => api('GET', `/workspaces/${w}/pages`))
  await ok(as('PUT', `/pages/${ids[5]}/ai-access`, { level: 'read' }))
  await t('list_pages by a connection, one level', () => api('GET', `/workspaces/${w}/pages`))
  await ok(as('PUT', `/pages/${ids[7]}/ai-access`, { level: 'none' }))
  await t('list_pages by a connection, one hidden', () => api('GET', `/workspaces/${w}/pages`))
}
await app.close()
await closeDb()
process.exit(0)
