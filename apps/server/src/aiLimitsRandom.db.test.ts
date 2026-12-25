// Random changes by a member, the member's connection and an admin's connection, mixed with what the admin sets
// (docs/adr/2768-*): nobody gets a page past a limit somebody else set, whatever the order of the steps. The member is an
// admin for a while now and then: an exception made then is an admin's and stays.
// More of it: SEEDS=20 STEPS=300 (each seed is a workspace of its own and repeats the same steps).
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `/tmp/inkling-ai-limits-random-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { aiRuleWidens } from '@inkling/shared'
import type { AiLimit, AiNode, AiRuleAt } from './aiRules'

/** What applies; what others set, with every exception; what others set alone. */
type State = Record<'now' | 'others' | 'plain', AiRuleAt>

const SEEDS = Number(process.env.SEEDS ?? 4)
const STEPS = Number(process.env.STEPS ?? 100)
const LEVELS = ['none', 'read', 'append', 'suggest', 'edit']

describe('[db] AI limits under random changes', { skip: !process.env.DATABASE_URL }, async () => {
  if (!process.env.DATABASE_URL) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { loadAiNodes, ruleAt } = await import('./aiRules')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Res = { statusCode: number; body: string; json(): any }
  let kim: U
  let lee: U
  before(async () => {
    kim = await h.makeUser('Kim')
    lee = await h.makeUser('Lee')
  })
  const call = (headers: Record<string, string>, method: string, url: string, payload?: object) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers, ...(payload ? { payload } : {}) }) as Promise<Res>
  const ok = async (r: Promise<Res>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.json()
  }

  for (const who of ['member', "the member's connection", "the admin's connection"] as const) {
    it(`${who}: ${SEEDS} workspaces, ${STEPS} steps each`, async () => {
      const done: Record<string, number> = {}
      for (let seed = 1; seed <= SEEDS; seed++) {
        let x = seed * 7919 + who.length
        const rnd = (n: number) => {
          x = (x * 1103515245 + 12345) & 0x7fffffff
          return (x >> 8) % n
        }
        const pick = <T>(a: readonly T[]) => a[rnd(a.length)]
        const ws = (await h.makeWorkspace(kim, [lee])).id
        const token = async (u: U) =>
          `Bearer ${(await ok(call({ cookie: u.cookie }, 'POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret}`
        const admin = { cookie: kim.cookie }
        const actor: Record<string, string> = who === 'member' ? { cookie: lee.cookie } : { authorization: await token(who.includes('admin') ? kim : lee) }
        /** whose limits do not hold the actor back: a connection never takes any away */
        const own = who === 'member' ? lee.id : null

        const all: string[] = []
        for (let i = 0; i < 24; i++) {
          const parentId = i < 5 ? null : pick(all.slice(0, 12))
          const r = await ok(call(rnd(3) ? admin : { cookie: lee.cookie }, 'POST', '/pages', { workspaceId: ws, title: `p${i}`, ...(parentId ? { parentId } : {}) }))
          all.push(r.page.id)
        }
        const role = (r: string) => db.execute(sql`UPDATE workspace_members SET role = ${r} WHERE workspace_id = ${ws} AND user_id = ${lee.id}`)
        /** Lee as an admin sets something, often an exception, and is a member again. */
        const asAdmin = async (p: string) => {
          await role('admin')
          await call({ cookie: lee.cookie }, 'PUT', `/pages/${p}/ai-access`, { ...(rnd(2) ? { target: 'section' } : {}), level: pick(['edit', 'edit', 'append', 'none']) })
          await role('member')
        }
        const adminStep = async () => {
          const p = pick(all)
          const k = rnd(9)
          if (k < 2) await call(admin, 'PUT', `/pages/${p}/ai-access`, { level: pick(LEVELS) })
          else if (k === 2) await call(admin, 'PUT', `/pages/${p}/divider`, { on: true })
          else if (k < 5) await call(admin, 'PUT', `/pages/${p}/ai-access`, { target: 'section', level: pick(LEVELS) })
          else if (k === 5) await call(admin, 'PATCH', `/pages/${p}`, { sortOrder: rnd(30) * 500 })
          else if (k === 6) await asAdmin(p)
          else if (rnd(2)) await call(admin, 'PUT', `/pages/${p}/child-sort`, { childSort: pick(['title', 'manual']) })
          else {
            // a limited folder with an opened section in it
            const [c] = (await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${p} AND deleted_at IS NULL ORDER BY sort_order LIMIT 1 OFFSET ${rnd(3)}`)) as unknown as { id: string }[]
            if (!c) return
            await call(admin, 'PUT', `/pages/${p}/ai-access`, { level: 'read' })
            await call(admin, 'PUT', `/pages/${c.id}/divider`, { on: true })
            await call(admin, 'PUT', `/pages/${c.id}/ai-access`, { target: 'section', level: pick(['edit', 'append']) })
          }
        }
        for (let i = 0; i < 26; i++) await adminStep()

        /** What applies on each page, and what would without the limits of the actor. An exception is an admin's, whoever that was. */
        const theirs = (l: AiLimit) => l.setBy !== own || l.opens
        const read = async (): Promise<Map<string, State>> => {
          const nodes = await loadAiNodes(db, all)
          const rest = new Map<string, AiNode>([...nodes].map(([id, n]) => [id, { ...n, own: n.own.filter(theirs), section: n.section.filter(theirs) }]))
          const none = new Map<string, AiNode>([...nodes].map(([id, n]) => [id, { ...n, own: n.own.filter((l) => l.setBy !== own), section: n.section.filter((l) => l.setBy !== own) }]))
          return new Map(all.filter((id) => nodes.has(id)).map((id) => [id, { now: ruleAt(nodes, id), others: ruleAt(rest, id), plain: ruleAt(none, id) }]))
        }
        const rowsOf = async (...ids: string[]) =>
          JSON.stringify([...(await loadAiNodes(db, ids)).values()].map((n) => ({ ...n, own: n.own.map((l) => ({ ...l, setBy: l.setBy === lee.id ? 'lee' : 'kim' })) })))
        const beyond = async (at: Map<string, State>, step: string) => {
          for (const [id, r] of at) if (aiRuleWidens(r.others, r.now)) assert.fail(`seed ${seed}, ${step}: ${r.now.level} where others allow ${r.others.level}. ${await rowsOf(id)}`)
        }

        let was = await read()
        await beyond(was, 'at the start')
        for (let i = 0; i < STEPS; i++) {
          const [p, q] = [pick(all), pick(all)]
          const to = rnd(4) ? q : null
          const sortOrder = rnd(30) * 500 - 3000
          const level = rnd(5) ? pick(LEVELS) : null
          const steps: [string, string, string, object?][] = [
            ['move', 'PATCH', `/pages/${p}`, { parentId: to }],
            ['move to a place', 'PATCH', `/pages/${p}`, { parentId: to, sortOrder }],
            ['order', 'PATCH', `/pages/${p}`, { sortOrder }],
            ['title', 'PATCH', `/pages/${p}`, { title: `t${rnd(99)}` }],
            ['pin', 'PUT', `/pages/${p}/pin`, { pinned: !!rnd(2) }],
            ['sort', 'PUT', `/pages/${p}/child-sort`, { childSort: pick(['title', 'manual']) }],
            ['line', 'PUT', `/pages/${p}/divider`, { on: true }],
            ['line off', 'PUT', `/pages/${p}/divider`, { on: false }],
            ['line from', 'PUT', `/pages/${p}/divider`, { on: true, from: q }],
            ['level', 'PUT', `/pages/${p}/ai-access`, { level }],
            ['level', 'PUT', `/pages/${p}/ai-access`, { level: 'edit' }],
            ['section', 'PUT', `/pages/${p}/ai-access`, { target: 'section', level }],
            ['section', 'PUT', `/pages/${p}/ai-access`, { target: 'section', level: 'edit' }],
            ['trash', 'DELETE', `/pages/${p}`],
            ['restore', 'POST', `/pages/${p}/restore`, {}],
            ['copy', 'POST', `/pages/${p}/duplicate`, rnd(2) ? {} : { parentId: to, subpages: !!rnd(2) }],
            ['new', 'POST', '/pages', { workspaceId: ws, title: `n${rnd(99)}`, ...(rnd(4) ? { parentId: p } : {}) }],
            ['scope', 'PATCH', `/pages/${p}`, { scope: pick(['private', 'shared']), parentId: null }],
            ['follow', 'PATCH', `/pages/${p}`, { parentId: q, aiAccess: 'follow' }],
            ['line off, open', 'PUT', `/pages/${p}/divider`, { on: false, openToAi: [q, p] }],
            ['owner', 'PUT', `/pages/${p}/owner`, { ownerId: lee.id }],
          ]
          // aimed at a section with an exception, which few random steps hit: its line moved to a page of the list, or a new one in it
          const [near] = i % 6 ? [] : ((await db.execute(sql`
            SELECT d.id AS head, s.id FROM pages d JOIN pages s ON s.parent_id IS NOT DISTINCT FROM d.parent_id AND s.workspace_id = d.workspace_id AND s.scope = d.scope AND NOT s.divider_before AND s.deleted_at IS NULL
             WHERE d.workspace_id = ${ws} AND d.divider_before AND d.deleted_at IS NULL AND EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = d.id AND a.slot = 'section' AND a.opens)
             ORDER BY md5(d.title || s.title || ${String(x)}), s.sort_order LIMIT 1
          `)) as unknown as { head: string; id: string }[])
          const [name, method, url, body] = near ? (['line in an opened section', 'PUT', `/pages/${near.id}/divider`, { on: true, ...(rnd(2) ? { from: near.head } : {}) }] as const) : pick(steps)
          const first = await call(actor, method, url, body)
          // what a right to the page would be good for: opening it, or the pages under its line
          const r =
            name !== 'owner' || first.statusCode >= 300 ? first : await call(actor, 'PUT', `/pages/${p}/ai-access`, rnd(2) ? { level: 'edit' } : { target: 'section', level: 'edit' })
          const step = `step ${i} (${name} ${JSON.stringify(body ?? {})}: ${r.statusCode})`
          assert.ok(r.statusCode < 500, `seed ${seed}, ${step} ${r.body}`)
          if (r.statusCode < 300) done[name] = (done[name] ?? 0) + 1
          const now = await read()
          for (const [id, n] of now) {
            const w = was.get(id)
            // an exception the actor made while an admin may go (taken back, narrowed, left behind): then the limits it was made to
            // must all be there again
            const back = w && !aiRuleWidens(w.plain, n.plain) && !aiRuleWidens(n.plain, n.others)
            if (w && !back && aiRuleWidens(w.others, n.others)) {
              assert.fail(`seed ${seed}, ${step}: ${id === p ? 'the page' : 'another page'} went ${w.others.level} -> ${n.others.level}. ${await rowsOf(id, p)}`)
            }
          }
          await beyond(now, step)
          if (name === 'copy' && r.statusCode < 300) {
            const made = (r.json().pages as { id: string }[]).map((m) => m.id)
            all.push(...made)
            const at = await read()
            const src = was.get(p)
            const copy = at.get(made[0])!
            if (src && aiRuleWidens(src.others, copy.others) && (aiRuleWidens(src.plain, copy.plain) || aiRuleWidens(copy.plain, copy.others))) assert.fail(`seed ${seed}, ${step}: the copy is ${at.get(made[0])!.others.level}, its original ${src.others.level}. ${await rowsOf(p, made[0])}`)
          }
          if (name === 'new' && r.statusCode < 300) all.push(r.json().page.id)
          if (all.length > 60) all.splice(rnd(all.length), 1)
          if (rnd(3) === 0) await adminStep()
          was = await read()
          await beyond(was, `after the admin's change that followed ${step}`)
        }
      }
      // the steps are taken, not only refused
      assert.ok(Object.keys(done).length >= 10, JSON.stringify(done))
    })
  }
})
