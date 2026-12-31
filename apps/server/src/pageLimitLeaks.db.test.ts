// Nothing tells of a page to someone its limit leaves out (docs/adr/3012-*): every GET route, the reading POST routes, the
// public links and every reading MCP tool, asked as each kind of person, compared with limitRules.ts. And what is asked
// about a hidden page by its address is answered like an address there never was.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitLeaks.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limit-leaks-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'
import type { PageKey, Viewer } from './sweepKit'
import { World } from './limitRules'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] pages only some roles see, asked in every way there is', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const kit = await import('./sweepKit')
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const { drainChangeLog } = await import('./context/changeLog')
  const apps = await kit.sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })

  const w = await kit.makeWorld(apps)
  const { people, id, ws } = w
  const ok = async (method: string, url: string, payload: object) => {
    const r = await apps.more.inject({ method: method as 'PUT', url: `/api${url}`, headers: { cookie: people.owner.cookie }, payload })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.body}`)
    return r.json()
  }
  const execs = (await ok('POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id as string
  const hr = (await ok('POST', `/workspaces/${ws}/roles`, { name: 'HR' })).role.id as string
  await ok('PUT', `/workspaces/${ws}/members/${people.other.id}/roles`, { roleIds: [execs] })
  await ok('PUT', `/pages/${id.planDeep}/access`, { userId: people.member.id, level: 'edit' })
  // a folder with a database in it, a second limit further down, one row, a page one of them is invited to, a published folder's page
  const LIMITS: [PageKey, string][] = [['vault', execs], ['staff', hr], ['boardSecret', execs], ['planDeep', hr], ['siteInner', execs]]
  for (const [k, role] of LIMITS) await ok('PUT', `/pages/${id[k]}/limit`, { roleIds: [role] })
  await drainChangeLog()

  // the same world in the rules of limitRules.ts
  const rules = new World()
  for (const [n, part] of [['owner', 'owner'], ['admin', 'admin'], ['member', 'member'], ['other', 'member'], ['guest', 'guest']] as const) rules.part.set(people[n].id, part)
  rules.has.set(people.other.id, new Set([execs]))
  for (const k of kit.KEYS) {
    const p = kit.PAGES[k] as { in?: PageKey; by: 'owner' | 'member' | 'other'; mine?: true }
    rules.pages.set(id[k], { id: id[k], parent: p.in ? id[p.in] : null, author: people[p.by].id, priv: !!p.mine, deleted: k === 'payBin', limits: LIMITS.filter(([x]) => x === k).map(([, r]) => ({ key: r, kept: false, roles: new Set([r]), since: 1 })) })
  }
  rules.invited.set(id.site, new Map([[people.guest.id, 1]]))
  rules.invited.set(id.board, new Map([[people.guest.id, 1]]))
  rules.invited.set(id.planDeep, new Map([[people.member.id, 1]]))

  const may = (v: Viewer): Set<PageKey> => {
    const web: PageKey[] = ['home', 'site', 'siteDoc'] // the public links, which everyone is asked for
    if (v === 'public') return new Set(web)
    const who = v === 'token' || v === 'mcp' ? 'member' : v
    const set = new Set([...web, ...kit.KEYS.filter((k) => rules.sees(people[who].id, id[k]))])
    if (v === 'mcp' || v === 'token') for (const k of ['noAi', 'noAiDeep'] as const) set.delete(k)
    return set
  }
  const typed = kit.typedIn(w)
  const tells = (text: string, asked: string) => kit.tellsOf(w, text, asked)
  /** As in every version: the audit log and the board of agents name private pages by id, without a title. */
  const byIdOnly = (route: string, k: PageKey, text: string) => k.startsWith('of') && /\/(audit|team-agents)$/.test(route) && !text.includes(w.word[k])

  /** Where an answer tells of the page, for the message. */
  const where = (text: string, k: PageKey) => {
    const i = [text.indexOf(w.word[k]), text.replace(typed, (m) => ' '.repeat(m.length)).indexOf(id[k])].find((x) => x >= 0) ?? 0
    return `…${text.slice(Math.max(0, i - 160), i + 120).replace(/\s+/g, ' ')}…`
  }

  it('the rules themselves: who sees what here', () => {
    const hidden = (v: Viewer) => kit.KEYS.filter((k) => !may(v).has(k)).sort()
    assert.deepEqual(hidden('owner'), ['ofMember', 'ofOther'])
    assert.deepEqual(hidden('admin'), ['ofMember', 'ofOther', 'ofOwner'])
    assert.deepEqual(hidden('member'), ['boardSecret', 'ofOther', 'ofOwner', 'pay', 'payBin', 'payDeep', 'siteInner', 'staff', 'staffRow', 'vault'])
    assert.deepEqual(hidden('other'), ['ofMember', 'ofOwner', 'planDeep', 'staff', 'staffRow'])
    assert.deepEqual([...may('guest')].sort(), ['board', 'boardRow', 'home', 'site', 'siteDoc'])
  })

  it('the world has a row of every kind that names a page, about a page some of them do not see', async () => {
    const { db } = await import('./db/index')
    const { sql } = await import('drizzle-orm')
    const hidden = kit.KEYS.filter((k) => !may('member').has(k) || !may('other').has(k)).map((k) => id[k])
    const cols = (await db.execute(sql`
      SELECT c.table_name AS t, c.column_name AS c, c.udt_name AS type, EXISTS (
               SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
                WHERE k.contype = 'f' AND k.confrelid = 'pages'::regclass AND k.conrelid = (quote_ident(c.table_name))::regclass AND a.attname = c.column_name) AS fk
        FROM information_schema.columns c JOIN information_schema.tables x ON x.table_name = c.table_name AND x.table_schema = c.table_schema AND x.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public'
    `)) as unknown as { t: string; c: string; type: string; fk: boolean }[]
    const missing: string[] = []
    let n = 0
    for (const { t, c, type, fk } of cols) {
      const names = fk || (type === 'uuid' && /(page|collection|row|head|root|parent|run)_id$/.test(c)) || type === 'jsonb' || type === 'json'
      if (!names) continue
      n++
      const [{ yes }] = (await db.execute(sql`SELECT EXISTS (SELECT 1 FROM ${sql.identifier(t)} WHERE ${type === 'uuid' ? sql`${sql.identifier(c)} = ANY(${`{${hidden.join(',')}}`}::uuid[])` : sql`${sql.identifier(c)}::text LIKE ANY(${`{${hidden.map((x) => `%${x}%`).join(',')}}`}::text[])`}) AS yes`)) as unknown as { yes: boolean }[]
      if (!yes && !(`${t}.${c}` in kit.NAMES_NO_HIDDEN_PAGE)) missing.push(`${t}.${c}`)
      if (yes && `${t}.${c}` in kit.NAMES_NO_HIDDEN_PAGE) missing.push(`${t}.${c} does name one: take it off the list`)
    }
    assert.ok(n > 60, `only ${n} columns`)
    assert.deepEqual(missing.sort(), [], 'make one in sweepKit.ts everyReference, or say in NAMES_NO_HIDDEN_PAGE why there is none')
  })

  const told = new Map<Viewer, Set<PageKey>>()
  const answered = new Map<string, number>()
  for (const v of kit.VIEWERS) {
    it(`routes, asked by ${v}`, { timeout: 600_000 }, async () => {
      const allowed = may(v)
      const leaks: string[] = []
      const seen = new Set<PageKey>()
      let n = 0
      for await (const a of kit.reads(apps, w, v)) {
        n++
        answered.set(a.route, Math.min(a.status, answered.get(a.route) ?? 999))
        assert.ok(a.status < 500, `${a.what}: ${a.status} ${a.text.slice(0, 300)}`)
        for (const k of tells(a.text, a.asked)) {
          seen.add(k)
          if (!allowed.has(k) && !byIdOnly(a.route, k, a.text)) leaks.push(`${a.what} → ${k}: ${where(a.text, k)}`)
        }
      }
      told.set(v, seen)
      assert.ok(n > 300, `only ${n} questions`)
      assert.deepEqual(leaks, [])
    })
  }
  it('the ways that are asked do tell of limited pages, to those who may see them', () => {
    const all = (v: Viewer) => kit.KEYS.filter((k) => may(v).has(k) && !told.get(v)!.has(k))
    for (const v of ['owner', 'admin', 'member', 'other', 'token'] as const) assert.deepEqual(all(v), [], v)
  })

  it('every reading route was asked something it answers: a question that only gets "not found" proves nothing', () => {
    const never = [...answered].filter(([r, s]) => s >= 300 && !kit.NEVER_ANSWERS.some(([x]) => x === r)).map(([r, s]) => `${r}: ${s}`)
    assert.deepEqual(never.sort(), [], 'ask it about something there is (sweepKit.ts reads), or say in NEVER_ANSWERS why not')
  })

  for (const who of ['owner', 'admin', 'member', 'other', 'guest'] as const) {
    it(`MCP tools of ${who}`, { timeout: 600_000 }, async () => {
      const allowed = may(who)
      const mcp = await h.connectMcp(apps.app, people[who], await h.mintToken(people[who], 'notes', `Sweep ${who}`))
      const leaks: string[] = []
      for (const [tool, args] of kit.toolCalls(w)) {
        const r = await mcp.tool(tool, args)
        for (const k of tells(r.text, JSON.stringify(args))) if (!allowed.has(k) || k.startsWith('noAi')) leaks.push(`${tool} ${JSON.stringify(args)} → ${k}: ${where(r.text, k)}`)
      }
      await mcp.close()
      assert.deepEqual(leaks, [])
    })
  }

  it('the address of a hidden page is answered like one there never was, for reading and for writing', { timeout: 600_000 }, async () => {
    const no = randomUUID()
    const odd: string[] = []
    const plain = (s: string, x: string) => s.replaceAll(x, 'ID')
    for (const r of apps.routes) {
      const url = kit.bare(r.url)
      if (!/^\/pages\/:id(\/|$)/.test(url)) continue
      const at = (x: string) => r.url.replace(/:([A-Za-z]+)/g, (_m, name: string) => (name === 'id' ? x : no))
      for (const [who, key] of [['member', 'pay'], ['member', 'staff'], ['guest', 'siteInner'], ['other', 'planDeep']] as [keyof typeof people, PageKey][]) {
        const ask = async (x: string) => {
          const a = await r.app.inject({ method: r.method as 'GET', url: at(x), headers: { cookie: people[who].cookie }, ...(r.method === 'GET' || r.method === 'DELETE' ? {} : { payload: {} }) })
          return `${a.statusCode} ${plain(a.body, x)}`
        }
        const [hidden, none] = [await ask(id[key]), await ask(no)]
        if (hidden !== none) odd.push(`${r.method} ${url} by ${who} on ${key}: ${hidden.slice(0, 160)} | ${none.slice(0, 160)}`)
      }
    }
    assert.deepEqual(odd, [])
  })
})
