// Several people read one page at once and the text is made once (docs/adr/3121-*): everybody gets what they
// get when they read alone, and a text kept from one person's read opens nothing to another.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/md/stateMarkdown.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-state-md-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] one text for many readers', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const kit = await import('../sweepKit')
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const collab = await import('../collab')
  const { clearStateMarkdown, stateMarkdownSize, stateMarkdownStats } = await import('./stateMarkdown')
  const apps = await kit.sweepApps()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Bot = Awaited<ReturnType<typeof h.connectMcp>>
  type Res = { statusCode: number; body: string; json: () => any }
  const ask = (u: U, method: string, url: string, payload?: object, app = apps.app) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) }) as Promise<Res>
  const ok = async (r: Promise<Res>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.json()
  }
  const t = (text: string) => [{ type: 'text', text, styles: {} }]
  const link = (ws: string, id: string) => ({ type: 'link', href: `/w/${ws}/p/${id}`, content: t('see there') })

  let kim: U // owner
  let lee: U // has the role the secret pages are for
  let park: U // a member without it
  const bots: Record<string, Bot> = {}
  let ws: string
  const id: Record<string, string> = {}
  const versions: string[] = []
  let secretVersion: string

  before(async () => {
    kim = await h.makeUser('Kim')
    lee = await h.makeUser('Lee')
    park = await h.makeUser('Park')
    ws = (await h.makeWorkspace(kim, [lee, park])).id
    const role = (await ok(ask(kim, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' }, apps.more))).role.id
    await ok(ask(kim, 'PUT', `/workspaces/${ws}/members/${lee.id}/roles`, { roleIds: [role] }, apps.more))
    const coll = async (title: string) => (await ok(ask(kim, 'POST', '/pages', { workspaceId: ws, kind: 'collection', title }))).page.id as string
    id.payroll = await coll('zqpayroll')
    id.noAi = await coll('zqnoai')
    id.secret = (await h.makeDocPage(ws, kim.id, 'zqsecret title', [{ type: 'paragraph', content: t('zqsecret body') }] as never)).id
    for (const k of ['payroll', 'secret']) await ok(ask(kim, 'PUT', `/pages/${id[k]}/limit`, { roleIds: [role] }, apps.more))
    await ok(ask(kim, 'PUT', `/pages/${id.noAi}/ai-access`, { level: 'none' }))
    const body = (n: number) => [
      { type: 'heading', props: { level: 2 }, content: t('Plan') },
      { type: 'paragraph', content: [...t('first '), link(ws, id.secret), ...t(' then '), link(ws, id.noAi)] },
      { type: 'table', content: { type: 'tableContent', headerRows: 1, rows: Array.from({ length: 30 }, (_, i) => ({ cells: [t(`r${i}`), t(i < n ? 'done' : 'open'), i ? t('') : [link(ws, id.secret)]] })) } },
      ...['payroll', 'noAi'].map((k) => ({ type: 'pageEmbed', props: { pageId: id[k], viewId: '' } })),
      ...Array.from({ length: 120 }, (_, i) => ({ type: 'paragraph', content: t(`line ${i}`) })),
    ]
    id.open = (await h.makeDocPage(ws, kim.id, 'Open', body(0) as never)).id
    const { blocksToStateBuffer } = await import('./convert')
    const { createSnapshot } = await import('../snapshotStore')
    for (const n of [3, 9]) await createSnapshot(id.open, { state: blocksToStateBuffer(body(n) as never) }, `v${n}`, kim.id)
    await createSnapshot(id.secret, { state: blocksToStateBuffer([{ type: 'paragraph', content: t('zqsecret old body') }] as never) }, 'old', kim.id)
    const rows = (await db.execute(sql`SELECT id, page_id AS page, label FROM page_snapshots WHERE page_id IN (${id.open}, ${id.secret}) ORDER BY created_at, id`)) as unknown as { id: string; page: string; label: string }[]
    versions.push(...rows.filter((r) => r.page === id.open).map((r) => r.id))
    secretVersion = rows.find((r) => r.page === id.secret)!.id
    for (const [k, u] of Object.entries({ kim, lee, park })) bots[k] = await h.connectMcp(apps.app, u, await h.mintToken(u, 'notes', `Bot of ${k}`), { user: { ...u, via: 'Agent' } })
  })
  after(async () => {
    for (const b of Object.values(bots)) await b.close()
    await collab.destroyCollab()
    await apps.close()
    await closeDb()
  })

  /** Everything that ends in the shared text, for each person and each person's AI. */
  const reads = () => {
    const out: [string, () => Promise<string>][] = []
    for (const [k, u] of Object.entries({ kim, lee, park })) {
      const get = (url: string) => async () => {
        const r = await ask(u, 'GET', url)
        return `${r.statusCode} ${r.body}`
      }
      for (const n of ['agent', 'plain', 'file']) out.push([`${k} export ${n}`, get(`/pages/${id.open}/export?format=md&notation=${n}`)])
      out.push([`${k} read`, get(`/pages/read?ids=${id.open},${id.secret}&budget=20000`)])
      out.push([`${k} preview`, get(`/pages/${id.open}/snapshots/${versions[0]}/preview`)])
      out.push([`${k} diff`, get(`/pages/${id.open}/snapshots/${versions[0]}/diff`)])
      out.push([`${k} diff two`, get(`/pages/${id.open}/snapshots/${versions[0]}/diff?against=${versions[1]}`)])
      out.push([`${k} secret`, get(`/pages/${id.secret}/export?format=md&notation=agent`)])
      out.push([`${k} secret preview`, get(`/pages/${id.secret}/snapshots/${secretVersion}/preview`)])
      out.push([`${k} secret version by the open page`, get(`/pages/${id.open}/snapshots/${secretVersion}/preview`)])
      out.push([`${k} secret version compared with the open page`, get(`/pages/${id.open}/snapshots/${versions[0]}/diff?against=${secretVersion}`)])
      out.push([`${k} AI read_page`, async () => (await bots[k].tool('read_page', { pageId: id.open, full: true })).text])
      out.push([`${k} AI read_pages`, async () => (await bots[k].tool('read_pages', { pageIds: [id.open, id.secret] })).text])
      out.push([`${k} AI diff_versions`, async () => (await bots[k].tool('diff_versions', { pageId: id.open, from: versions[0] })).text])
    }
    return out
  }

  it('together: each gets what they get alone, and nobody what is not for them', async () => {
    // who edited last is filled in from the change log a moment after the write
    await (await import('../context/changeLog')).drainChangeLog()
    const alone = new Map<string, string>()
    for (const [name, read] of reads()) {
      clearStateMarkdown()
      alone.set(name, await read())
    }
    // the readers do differ, or this would prove nothing
    assert.match(alone.get('lee AI read_page')!, /zqpayroll/)
    assert.doesNotMatch(alone.get('park AI read_page')!, /zqpayroll/)
    assert.match(alone.get('lee export file')!, /zqsecret title/)
    assert.match(alone.get('kim export file')!, /zqnoai/)
    assert.match(alone.get('lee read')!, /zqsecret body/)
    for (let round = 0; round < 3; round++) {
      clearStateMarkdown()
      // another order each round: another reader is first
      const list = reads()
      const turned = [...list.slice(round * 17), ...list.slice(0, round * 17)]
      const got = await Promise.all(turned.map(async ([name, read]) => [name, await read()] as const))
      for (const [name, text] of got) {
        assert.equal(text, alone.get(name), name)
        if (name.startsWith('park')) assert.doesNotMatch(text, /zqsecret|zqpayroll/, name)
        if (name.includes(' AI ')) assert.doesNotMatch(text, /zqnoai/, name)
        if (/secret version/.test(name)) assert.match(text, /^404 /, name)
      }
    }
  })

  it('six reads of one text at once make it once', async () => {
    clearStateMarkdown()
    const made = stateMarkdownStats.made
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => bots[['kim', 'lee', 'park'][i % 3]].tool('read_page', { pageId: id.open, full: true })))
    assert.ok(all.every((r) => !r.isError))
    assert.equal(stateMarkdownStats.made - made, 1)
    assert.equal(stateMarkdownSize().making, 0)
  })

  it('a kept text is not given once the page is limited, or the version is gone', async () => {
    const url = `/pages/${id.open}/snapshots/${versions[1]}/preview`
    assert.equal((await ask(park, 'GET', url)).statusCode, 200)
    const role = (await ok(ask(kim, 'GET', `/workspaces/${ws}/roles`, undefined, apps.more))).roles[0].id
    await ok(ask(kim, 'PUT', `/pages/${id.open}/limit`, { roleIds: [role] }, apps.more))
    for (const u of [url, `/pages/${id.open}/snapshots/${versions[1]}/diff`, `/pages/${id.open}/export?format=md&notation=agent`]) assert.equal((await ask(park, 'GET', u)).statusCode, 404, u)
    assert.equal((await bots.park.tool('read_page', { pageId: id.open, full: true })).isError, true)
    assert.equal((await ask(lee, 'GET', url)).statusCode, 200)
    await db.execute(sql`DELETE FROM page_snapshots WHERE id = ${versions[1]}`)
    assert.equal((await ask(lee, 'GET', url)).statusCode, 404)
  })

  it('a text that cannot be made is not kept, and the next one asks again', async () => {
    const { stateMarkdown } = await import('./stateMarkdown')
    const bad = new Uint8Array([1, 2, 3, 250])
    await Promise.all([assert.rejects(stateMarkdown(bad, 'agent')), assert.rejects(stateMarkdown(bad, 'agent'))])
    assert.equal(stateMarkdownSize().making, 0)
    await assert.rejects(stateMarkdown(bad, 'agent'))
  })
})
