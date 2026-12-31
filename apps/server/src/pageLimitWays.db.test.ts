// The list of every way the server tells somebody of pages (waysOut.ts, docs/adr/3017-*) is complete, and what is on it says
// nothing of a page the asker may not see. A new route, tool, socket message, mail, event or CLI address that is not on the
// list fails here. The reading routes are asked in pageLimitLeaks.db.test.ts, what is sent by itself in pageLimitOutward.db.test.ts.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitWays.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limit-ways-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { SLACK_EVENT_KINDS, WEBHOOK_EVENTS } from '@inkling/shared'
import type { PageKey, User } from './sweepKit'
import { HANGS, HOOK_EVENTS, MAILS, MINE, NO_PAGES, NO_SHOWN_ANSWER, PROBED, READ_BY_POST, SLACK_EVENTS, SOCKET_MESSAGES, TOOLS_BY_ID } from './waysOut'

const HAS_DB = !!process.env.DATABASE_URL
const SRC = path.resolve(import.meta.dirname)
const sources = (dir: string) =>
  readdirSync(dir, { recursive: true })
    .map((f) => String(f).replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts') && !/\.test\.|testHarness|TestKit|sweepKit|waysOut/.test(f))
    .map((f) => [f, readFileSync(path.join(dir, f), 'utf8')] as const)

describe('[db] every way out, and pages one may not see', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const kit = await import('./sweepKit')
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const apps = await kit.sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })
  const listed = new Map<string, string>([...PROBED.map((p) => [p.route, 'probed'] as const), ...READ_BY_POST.map((r) => [r, 'read'] as const), ...MINE.map((m) => [m.route, 'mine'] as const), ...NO_PAGES.flatMap(([why, rs]) => rs.map((r) => [r, why] as const))])

  // ---- the lists are complete --------------------------------------------------------

  it('every route in the source is asked, probed, or on the list with a reason', () => {
    const asked = new Set(apps.routes.filter((r) => r.method === 'GET').map((r) => kit.bare(r.url)))
    const found = new Set<string>()
    const missing: string[] = []
    for (const [f, text] of sources(SRC)) {
      for (const m of text.matchAll(/\b(?!assetOwner)\w+\s*\.(get|post|put|patch|delete)(?:<[^(]*>)?\(\s*['"`](\/[^'"`]*)['"`]/g)) {
        const route = `${m[1].toUpperCase()} ${m[2]}`
        found.add(route)
        const known = m[1] === 'get' ? asked.has(m[2]) || NOT_ASKED.some(([re]) => re.test(m[2])) || kit.NOT_READ.some(([re]) => re.test(m[2])) : listed.has(route)
        if (!known) missing.push(`${route} (${f})`)
      }
      // a route by any other spelling would not be seen above
      if (/\.route\(\{/.test(text)) missing.push(`${f} makes a route with .route({…})`)
    }
    assert.deepEqual([...new Set(missing)], [], 'say in waysOut.ts what these tell of pages; a GET route needs its module in sweepKit.ts sweepApps')
    assert.deepEqual([...listed.keys()].filter((r) => !found.has(r)), [], 'on the list, but no longer in the source')
    assert.ok(found.size > 350, `only ${found.size} routes found`)
  })
  /** GET routes of index.ts and of modules without pages, which the test app leaves out. */
  const NOT_ASKED: [RegExp, string][] = [
    [/^\/health/, 'alive or not'],
    [/^\/auth\/oidc\//, 'goes to the sign-in provider'],
    [/^\/legal(\/|$)/, 'texts of the operator'],
    [/^\/\.well-known\//, 'OAuth metadata'],
    [/^\/oauth\/authorize(\/|$)/, 'consent, before there is a connection'],
    [/^\/mcp$/, 'the tools are asked one by one'],
  ]

  it('every tool is asked, or named on the list', async () => {
    const mcp = await h.connectMcp(apps.app, me, await h.mintToken(me))
    const { RETIRED_TOOLS } = await import('./mcpTools/profiles')
    const names = [...(await mcp.client.listTools()).tools.map((t) => t.name), ...Object.keys(RETIRED_TOOLS)] // old names still answer
    await mcp.close()
    const read = new Set(kit.toolCalls(w).map(([n]) => n))
    assert.deepEqual(names.filter((n) => !read.has(n) && !(n in TOOLS_BY_ID)), [])
    assert.deepEqual(Object.keys(TOOLS_BY_ID).filter((n) => !names.includes(n)), [])
    assert.ok(names.length > 40)
    const made = sources(SRC).flatMap(([, text]) => [...text.matchAll(/\.registerTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]))
    assert.deepEqual([...new Set(made)].filter((n) => !names.includes(n)).filter((n) => n !== 'more_tools'), [], 'registered, but not in the list a connection gets')
  })

  it('every socket message, mail and event is on the list', () => {
    const kinds = new Set<string>()
    const mails: Record<string, number> = {}
    for (const [f, text] of sources(SRC)) {
      for (const m of text.matchAll(/(?:broadcastToPage|broadcastToUser|tellPerson|tellScreens|tellOne|sendStateless|broadcastStateless)\(([^\n]*)/g)) {
        for (const t of m[1].matchAll(/\bt: '([a-z-]+)'/g)) kinds.add(t[1])
        // a message in a constant has to be found by its name
        const named = /,\s*([A-Z_]+)\)/.exec(m[1])?.[1]
        if (named) for (const t of new RegExp(`${named}\\s*=\\s*\\{[^}]*\\bt: '([a-z-]+)'`).exec(text)?.slice(1) ?? [`${named} in ${f}`]) kinds.add(t)
      }
      const n = f === 'mail.ts' ? 0 : [...text.matchAll(/\bawait sendMail\(|[^\w.]sendMail\(/g)].length
      if (n) mails[f] = n
    }
    assert.deepEqual([...kinds].sort(), Object.keys(SOCKET_MESSAGES).sort())
    assert.deepEqual(mails, Object.fromEntries(Object.entries(MAILS).map(([f, [n]]) => [f, n])))
    assert.deepEqual([...WEBHOOK_EVENTS].sort(), HOOK_EVENTS)
    assert.deepEqual([...SLACK_EVENT_KINDS].sort(), SLACK_EVENTS)
  })

  it('the CLI asks only routes that are on the lists', () => {
    const known = [...listed.keys(), ...apps.routes.map((r) => `${r.method} ${kit.bare(r.url)}`)].map((r) => r.slice(r.indexOf(' ') + 1).split('/').map((p) => (p.startsWith(':') ? '*' : p)).join('/'))
    const unknown: string[] = []
    let n = 0
    for (const [f, text] of sources(path.resolve(SRC, '../../cli/src'))) {
      for (const m of text.matchAll(/['"`](\/api\/[^'"`?\s]*?)(?:\$\{qs\})?(?:\?[^'"`]*)?['"`]/g)) {
        n++
        const url = kit.bare(m[1].replace(/\$\{[^}]*\}/g, '*'))
        if (!known.includes(url) && !/^\/(health|auth\/(login|me|mode))$/.test(url)) unknown.push(`${url} (${f})`)
      }
    }
    assert.deepEqual(unknown, [])
    assert.ok(n > 10, `only ${n} addresses found in the CLI`)
  })

  // ---- and what is on them tells nothing ---------------------------------------------

  const w = await kit.makeWorld(apps)
  const me = w.people.member
  const asOwner = async (method: string, url: string, payload: object) => {
    const r = await apps.more.inject({ method: method as 'PUT', url: `/api${url}`, headers: { cookie: w.people.owner.cookie }, payload })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.body}`)
    return r.json()
  }
  const role = (await asOwner('POST', `/workspaces/${w.ws}/roles`, { name: 'Execs' })).role.id as string
  await asOwner('PUT', `/pages/${w.id.vault}/limit`, { roleIds: [role] })
  /** `other` has a level for everything on the pages that are hidden from them, so that only the limit is in the way. */
  await asOwner('PUT', `/pages/${w.id.pay}/access`, { userId: w.people.other.id, level: 'full' })
  await asOwner('PUT', `/pages/${w.id.staff}/access`, { userId: w.people.other.id, level: 'full' })

  const words = Object.fromEntries(kit.KEYS.map((k) => [w.word[k], k])) as Record<string, PageKey>
  // next to what they do see: a page under one, a row of a database
  for (const k of ['planDeep', 'boardSecret'] as const) await asOwner('PUT', `/pages/${w.id[k]}/limit`, { roleIds: [role] })
  const HIDDEN = new Set<PageKey>(['vault', 'pay', 'payDeep', 'payBin', 'staff', 'staffRow', 'planDeep', 'boardSecret'])
  const tells = (text: string) => Object.keys(words).filter((x) => HIDDEN.has(words[x]) && text.includes(x)).map((x) => words[x])
  const weak: string[] = []

  it('changing something hidden is answered like changing something that never was', { timeout: 900_000 }, async () => {
    const odd: string[] = []
    let n = 0
    for (const p of PROBED) {
      const [method, url] = p.route.split(' ')
      const app = apps.routes.find((r) => r.method === method && kit.bare(r.url) === url)?.app
      assert.ok(app, `${p.route}: its module is not in sweepApps`)
      const real = p.names === 'page' ? w.id.pay : p.names === 'database' ? w.id.staff : w.hang[HANGS[p.names]]
      assert.ok(real, `${p.route}: the world has no ${p.names}`)
      const none = p.names === 'seq' ? '999999999' : randomUUID()
      const rest: Record<string, string> = { userId: w.people.other.id, token: 'x', key: 'x', source: w.id.home, sid: w.hang.snapshot ?? w.ws, blockId: 'b', fieldId: 'x', ruleId: randomUUID(), inviteId: randomUUID() }
      for (const [who, u] of [['member', me], ['other', w.people.other]] as [string, User][]) {
        const ask = async (x: string) => {
          const at = url.replace(/:([A-Za-z]+)/g, (_m, name: string) => (url.startsWith('/workspaces/') && name === 'id' ? w.ws : url.startsWith('/plugins/') ? (name === 'id' ? 'example' : x) : name === 'id' || name === 'seq' ? x : (rest[name] ?? x)))
          const body = p.body?.(w, x)
          // an upload names its page in the address
          const q = ['POST /files', 'POST /workspaces/:id/import', 'POST /workspaces/:id/import-folder'].includes(p.route) ? `?workspaceId=${w.ws}&pageId=${x}&parentId=${x}` : ''
          const [file, type] = p.route === 'POST /workspaces/:id/import' ? ['x.md', 'text/markdown'] : ['x.txt', 'text/plain']
          const upload = `--zz\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: ${type}\r\n\r\nhello\r\n--zz--\r\n`
          const r = await app.inject({ method: method as 'POST', url: `/api${at}${q}`, headers: { cookie: u.cookie, ...(q ? { 'content-type': 'multipart/form-data; boundary=zz' } : {}) }, ...(q ? { payload: upload } : body ? { payload: body } : {}) })
          assert.ok(r.statusCode < 500, `${p.route}: ${r.body}`)
          return { status: r.statusCode, text: r.body.replaceAll(x, 'IT').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'WHEN') }
        }
        const hidden = await ask(real)
        const never = await ask(none)
        n++
        if (hidden.status !== never.status || hidden.text !== never.text) odd.push(`${p.route} by ${who}: ${hidden.status} ${hidden.text.slice(0, 160)} | ${never.status} ${never.text.slice(0, 160)}`)
        if (tells(hidden.text).length) odd.push(`${p.route} by ${who} tells of ${tells(hidden.text).join()}`)
        if (hidden.status === 400 && !/Parent page is invalid|Invalid parent page|Pick a page you can see/.test(hidden.text)) weak.push(`${p.route}: ${hidden.text.slice(0, 140)}`)
      }
    }
    assert.deepEqual(odd, [])
    assert.ok(n > 150)
  })

  it('these probes get as far as the page: none is turned away for its form', () => {
    assert.deepEqual([...new Set(weak)], [], 'give them a body the route takes')
  })

  it('tools that are given a hidden page answer as for one that never was', { timeout: 600_000 }, async () => {
    const odd: string[] = []
    for (const u of [me, w.people.other]) {
      const mcp = await h.connectMcp(apps.app, u, await h.mintToken(u))
      for (const [tool, args] of Object.entries(TOOLS_BY_ID)) {
        if (typeof args === 'string') continue
        const db = ['create_chart', 'create_view', 'create_row', 'create_rows', 'update_fields'].includes(tool)
        const ask = async (x: string) => {
          const a = args({ ...w, hang: x === 'never' ? Object.fromEntries(Object.keys(w.hang).map((k) => [k, randomUUID()])) : w.hang }, x === 'never' ? randomUUID() : x)
          const r = await mcp.tool(tool, a)
          let text = r.text
          for (const v of Object.values(a)) if (typeof v === 'string' && v.length > 30) text = text.replaceAll(v, 'IT').replaceAll(v.slice(0, 8), 'IT')
          return `${r.isError ? 'error ' : ''}${text}`
        }
        const hidden = await ask(tool === 'update_row' ? w.id.staffRow : db ? w.id.staff : w.id.pay)
        const never = await ask('never')
        if (hidden !== never) odd.push(`${tool} by ${u.name}: ${hidden.slice(0, 200)} | ${never.slice(0, 200)}`)
        if (tells(hidden).length) odd.push(`${tool} by ${u.name} tells of ${tells(hidden).join()}`)
      }
      await mcp.close()
    }
    assert.deepEqual(odd, [])
  })

  it('changing what one does see tells nothing of what is hidden next to it', { timeout: 900_000 }, async () => {
    const { db } = await import('./db/index')
    const { sql } = await import('drizzle-orm')
    const one = async (q: ReturnType<typeof sql>) => String(((await db.execute(q)) as unknown as { x: unknown }[])[0]?.x ?? '')
    const leaks: string[] = []
    const best = new Map<string, string>()
    const mine = await one(sql`SELECT id AS x FROM oauth_grants WHERE user_id = ${me.id} AND range_page_id = ${w.id.pay} LIMIT 1`)
    const key = await one(sql`SELECT id AS x FROM api_tokens WHERE user_id = ${me.id} AND range_page_id = ${w.id.pay} LIMIT 1`)
    const binned = ((await apps.app.inject({ method: 'POST', url: '/api/pages', headers: { cookie: me.cookie }, payload: { workspaceId: w.ws, title: 'binned' } })).json() as { page: { id: string } }).page.id
    await apps.app.inject({ method: 'DELETE', url: `/api/pages/${binned}`, headers: { cookie: me.cookie } })
    /** Per kind of thing: what the member sees that has something hidden under it, above its row or in its fields. */
    const seen: Record<string, () => Promise<string[]>> = {
      page: async () => [w.id.plan, w.id.home, w.id.folder, w.id.boardRow, w.id.board, binned],
      database: async () => [w.id.board],
      view: async () => [await one(sql`SELECT id AS x FROM collection_views WHERE page_id = ${w.id.board} AND name = 'Linked'`)],
      rowTemplate: async () => [w.hang.boardTemplate],
      thread: async () => [await one(sql`SELECT id AS x FROM comments WHERE page_id = ${w.id.plan} AND author_id = ${me.id} LIMIT 1`)],
      suggestion: async () => [await one(sql`SELECT id AS x FROM section_suggestions WHERE page_id = ${w.id.plan} AND status = 'open' LIMIT 1`), await one(sql`SELECT id AS x FROM section_suggestions WHERE page_id = ${w.id.home} AND status = 'open' LIMIT 1`)],
      later: async () => [await one(sql`SELECT id AS x FROM later_items WHERE page_id = ${w.id.plan} AND user_id = ${me.id} LIMIT 1`)],
      seq: async () => [await one(sql`SELECT max(seq)::text AS x FROM page_changes WHERE page_id = ${w.id.plan}`)],
      file: async () => [w.hang['plan.file']],
      snapshot: async () => [await one(sql`SELECT id AS x FROM page_snapshots WHERE page_id = ${w.id.plan} LIMIT 1`)],
      mine: async () => [''],
    }
    const last = (r: string) => (/\/purge$/.test(r) ? 4 : r === 'DELETE /pages/:id' ? 2 : /restore$/.test(r) ? 3 : /^DELETE/.test(r) || /form-link|\/split$|reject|withdraw/.test(r) ? 1 : 0)
    const all = [...PROBED, ...MINE.map((m) => ({ ...m, names: 'mine' as const, body: (x: typeof w) => m.body(x, { grant: mine }) }))].sort((a, b) => last(a.route) - last(b.route))
    for (const p of all) {
      const [method, url] = p.route.split(' ')
      const app = apps.routes.find((r) => r.method === method && kit.bare(r.url) === url)?.app
      assert.ok(app, `${p.route}: its module is not in sweepApps`)
      if (/purge$/.test(p.route)) await apps.app.inject({ method: 'DELETE', url: `/api/pages/${binned}`, headers: { cookie: me.cookie } }) // it was taken out of the trash above
      for (const x of (await seen[p.names]()).filter((v) => v || p.names === 'mine')) {
        const row = await one(sql`SELECT id AS x FROM page_snapshots WHERE page_id = ${w.id.plan} LIMIT 1`)
        const rest: Record<string, string> = { userId: w.people.other.id, token: w.hang.inviteOwn, key: 'x', source: w.id.home, sid: row, blockId: 'b', fieldId: 'ballot', ruleId: w.hang.rule, inviteId: randomUUID(), grant: mine }
        const at = url.replace(/:([A-Za-z]+)/g, (_m, name: string) => (/^\/(me\/)?workspaces\//.test(url) && name === 'id' ? w.ws : url.startsWith('/oauth/grants') || url.startsWith('/agent-tokens') ? mine : url.startsWith('/tokens') ? key : url.startsWith('/plugins/') ? (name === 'id' ? 'example' : x) : name === 'id' || name === 'seq' ? x : (rest[name] ?? x)))
        const body = p.body?.(w, x)
        const files = ['POST /files', 'POST /workspaces/:id/import', 'POST /workspaces/:id/import-folder'].includes(p.route)
        const q = files ? `?workspaceId=${w.ws}&pageId=${x}&parentId=${x}` : ''
        const [file, type] = p.route === 'POST /workspaces/:id/import' ? ['x.md', 'text/markdown'] : ['x.txt', 'text/plain']
        const upload = `--zz\r\nContent-Disposition: form-data; name="file"; filename="${file}"\r\nContent-Type: ${type}\r\n\r\nhello\r\n--zz--\r\n`
        const r = await app.inject({ method: method as 'POST', url: `/api${at}${q}`, headers: { cookie: me.cookie, ...(files ? { 'content-type': 'multipart/form-data; boundary=zz' } : {}) }, ...(files ? { payload: upload } : body ? { payload: body } : {}) })
        assert.ok(r.statusCode < 500, `${p.route}: ${r.body}`)
        const asked = `${at} ${JSON.stringify(body ?? {})}`
        const told = kit.tellsOf(w, r.body, asked).filter((k) => HIDDEN.has(k))
        if (told.length) leaks.push(`${p.route} on ${kit.KEYS.find((k) => w.id[k] === x) ?? x} tells of ${told.join()}: ${r.body.slice(0, 300)}`)
        const was = best.get(p.route)
        if (!was || (!was.startsWith('2') && r.statusCode < 300)) best.set(p.route, `${r.statusCode} ${r.body.slice(0, 160)}`)
      }
    }
    assert.deepEqual(leaks, [])
    const never = [...best].filter(([r, b]) => !b.startsWith('2') && !NO_SHOWN_ANSWER.some(([re]) => re.test(r))).map(([r, b]) => `${r}: ${b}`)
    assert.deepEqual(never.sort(), [], 'these never did what they are for: ask them properly, or say in NO_SHOWN_ANSWER why not')
  })
})
