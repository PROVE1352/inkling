// What leaves the server without anyone asking (docs/adr/3012-*): the bell, mail, digests, push, webhooks, Slack and
// reminders about a page only some roles see. Each is tried twice: written before the page was limited and still waiting to be
// sent, and written after. The people who may see the page get theirs, and a page everyone sees shows that every way works.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitOutward.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limit-outward-${process.pid}`
process.env.PUSH_TEST_ALLOW_LOOPBACK = '1'
process.env.WEBHOOK_TEST_ALLOW_LOOPBACK = '1'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
// the test sends the mails itself
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { createECDH, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { after, describe, it } from 'node:test'
import type { User } from './sweepKit'

const HAS_DB = !!process.env.DATABASE_URL

/** Keeps the raw text of each mail; offers no STARTTLS. */
function fakeSmtp() {
  const mails: string[] = []
  const server = createTcpServer((sock) => {
    let data = false
    let buf = ''
    sock.write('220 localhost ESMTP test\r\n')
    sock.on('error', () => {})
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (;;) {
        const end = buf.indexOf(data ? '\r\n.\r\n' : '\r\n')
        if (end < 0) return
        const part = buf.slice(0, end)
        buf = buf.slice(end + (data ? 5 : 2))
        if (data) {
          mails.push(part)
          data = false
          sock.write('250 OK queued\r\n')
          continue
        }
        const cmd = part.slice(0, 4).toUpperCase()
        data = cmd === 'DATA'
        sock.write(data ? '354 go ahead\r\n' : cmd === 'QUIT' ? '221 bye\r\n' : cmd === 'EHLO' ? '250 localhost\r\n' : '250 OK\r\n')
        if (cmd === 'QUIT') sock.end()
      }
    })
  })
  return { mails, server }
}
/** Quoted-printable and base64 undone, enough to search. */
const mailText = (s: string) => {
  const plain = s.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))
  return plain + (s.match(/(?:[A-Za-z0-9+/]{40,}={0,2}\r?\n?)+/g) ?? []).map((b) => Buffer.from(b, 'base64').toString('utf8')).join('\n')
}
const bodyOf = (req: IncomingMessage) =>
  new Promise<Buffer>((r) => {
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => parts.push(c)).on('end', () => r(Buffer.concat(parts)))
  })

describe('[db] limited pages and what the server sends by itself', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const smtp = fakeSmtp()
  await new Promise<void>((r) => smtp.server.listen(0, '127.0.0.1', () => r()))
  process.env.SMTP_HOST = '127.0.0.1'
  process.env.SMTP_PORT = String((smtp.server.address() as AddressInfo).port)
  process.env.MAIL_FROM = 'Inkling <noreply@example.com>'

  // one server is the push service, the webhook's receiver and Slack
  const got: { path: string; body: Buffer }[] = []
  const TOKEN = 'xoxb-111-222-SECRETTOKENVALUEabcdef'
  const web = createServer(async (req, res) => {
    const url = req.url ?? ''
    got.push({ path: url, body: await bodyOf(req) })
    if (url.startsWith('/push/')) return void res.writeHead(201).end()
    if (!url.startsWith('/slack/')) return void res.writeHead(200).end('ok')
    const more = url.endsWith('auth.test') ? { team_id: 'T0TEAM01', team: 'Team', user_id: 'U0BOT', bot_id: 'B1' } : url.endsWith('conversations.info') ? { channel: { id: 'C0CHAN01', name: 'news' } } : { ts: '1.2' }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, ...more }))
  })
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
  process.env.SLACK_TEST_API_URL = `${base}/slack`

  const kit = await import('./sweepKit')
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const outbox = await import('./outbox')
  const engine = await import('./notify/engine')
  const mailer = await import('./notify/mailer')
  const digest = await import('./notify/digest')
  const push = await import('./push/deliver')
  const crypto = await import('./push/webPushCrypto')
  const webhooks = await import('./webhooks')
  const slack = await import('./slack/notify')
  const { scanDueReminders, localTodayISO } = await import('./md/reminders')
  const { drainChangeLog } = await import('./context/changeLog')
  ;(await import('./push/config')).pushPolicy.allowLoopbackForTests = true
  outbox.setOutboxAutorun(false)
  const apps = await kit.sweepApps()

  after(async () => {
    mailer.clearMailTimers()
    await outbox.stopOutboxWorker()
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
    web.closeAllConnections()
    await new Promise<void>((r) => web.close(() => r()))
    await new Promise<void>((r) => smtp.server.close(() => r()))
  })

  type U = User
  const ok = async (u: U, method: string, url: string, payload?: object, a = /\/(limit|roles|access|webhooks|slack|notification-settings)\b/.test(url) ? apps.more : apps.app) => {
    const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return r.body ? r.json() : {}
  }

  /** What went out since the last time, as text, per way. */
  function sorter(devices: Record<string, { path: string; open: (b: Buffer) => string }>) {
    let at = got.length
    let mails = smtp.mails.length
    return () => {
      const now = got.slice(at)
      const post = smtp.mails.slice(mails).map(mailText)
      at = got.length
      mails = smtp.mails.length
      return {
        push: Object.fromEntries(Object.entries(devices).map(([n, d]) => [n, now.filter((x) => x.path === d.path).map((x) => d.open(x.body)).join('\n')])),
        hook: now.filter((x) => x.path.startsWith('/hook')).map((x) => x.body.toString()).join('\n'),
        slack: now.filter((x) => x.path.includes('chat.')).map((x) => decodeURIComponent(x.body.toString().replaceAll('+', ' '))).join('\n'),
        mail: (u: U) => post.filter((m) => m.includes(u.email)).join('\n'),
      }
    }
  }
  function device(name: string) {
    const ecdh = createECDH('prime256v1')
    ecdh.generateKeys()
    const auth = randomBytes(16)
    const path = `/push/${name}-${randomBytes(4).toString('hex')}`
    return { path, sub: { endpoint: `${base}${path}`, keys: { p256dh: crypto.b64u(ecdh.getPublicKey()), auth: crypto.b64u(auth) } }, open: (b: Buffer) => crypto.decryptPayload(b, ecdh.getPrivateKey(), auth).toString('utf8') }
  }
  async function send(wsId: string, people: U[]) {
    await engine.flushNotifications()
    await webhooks.flushWebhookEmits()
    for (const u of people) await mailer.sendInstantMails(u.id)
    await mailer.runMailDigests(new Date(), { force: true })
    await digest.runAgentSummaries(new Date(), { force: true })
    await digest.runAgentWebhookDigests(new Date(), { force: true })
    await slack.runSlackDigests(new Date(), { force: true, workspaceIds: [wsId] })
    await webhooks.flushWebhookEmits()
    await push.flushPush()
    await slack.flushSlack()
    // a pass does not wait for its deliveries
    for (let i = 0; i < 300; i++) {
      await outbox.drainOutbox('webhook')
      const [r] = (await db.execute(sql`SELECT count(*)::int AS n FROM outbox WHERE topic = 'webhook' AND state = 'pending' AND available_at <= now() AND workspace_id = ${wsId}`)) as unknown as { n: number }[]
      if (webhooks._queueSize() === 0 && r.n === 0) break
      await new Promise((res) => setTimeout(res, 20))
    }
  }

  async function scene() {
    const [owner, kim, lee, guest] = await Promise.all(['Owner', 'Kim', 'Lee', 'Guest'].map((n) => h.makeUser(n)))
    const ws = (await h.makeWorkspace(owner, [kim, lee])).id
    const execs = (await ok(owner, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(owner, 'PUT', `/workspaces/${ws}/members/${kim.id}/roles`, { roleIds: [execs] })
    const page = async (title: string, parentId?: string) => (await ok(owner, 'POST', '/pages', { workspaceId: ws, title, ...(parentId ? { parentId } : {}) })).page.id as string
    const folder = await page('zzvault')
    const secret = await page('zzsecret', folder)
    const open = await page('zzopen')
    for (const p of [folder, open]) await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${p}, ${guest.id}, 'comment')`)
    const devices = { kim: device('kim'), lee: device('lee'), guest: device('guest') }
    await ok(kim, 'POST', '/push/subscriptions', devices.kim.sub)
    await ok(lee, 'POST', '/push/subscriptions', devices.lee.sub)
    await ok(guest, 'POST', '/push/subscriptions', devices.guest.sub)
    await ok(owner, 'POST', `/workspaces/${ws}/webhooks`, { url: `${base}/hook`, kind: 'generic', events: ['comment', 'mention', 'reminder', 'page_created', 'review_due', 'assigned', 'agent_digest'] })
    await ok(owner, 'PUT', `/workspaces/${ws}/slack`, { botToken: TOKEN, signingSecret: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', channelId: 'C0CHAN01', events: ['mention', 'assigned', 'suggestion', 'reply', 'digest'] })
    const say = async (pageId: string, word: string) => {
      await ok(owner, 'POST', `/pages/${pageId}/comments`, { blockId: 'b', body: `@Kim @Lee @Guest ${word}`, mentionUserIds: [kim.id, lee.id, guest.id] })
    }
    const limit = () => ok(owner, 'PUT', `/pages/${folder}/limit`, { roleIds: [execs] })
    return { owner, kim, lee, guest, ws, execs, folder, secret, open, page, say, limit, people: [kim, lee, guest], out: sorter(devices) }
  }
  const SECRET = /zzvault|zzsecret|zzsaid/
  type Out = ReturnType<ReturnType<typeof sorter>>
  const nothingSecret = (o: Out, s: Awaited<ReturnType<typeof scene>>, when: string) => {
    for (const [way, text] of [['push to the guest', o.push.guest], ['mail to the guest', o.mail(s.guest)]] as const) assert.doesNotMatch(text, SECRET, `${way}, ${when}`)
    for (const [way, text] of [['push to Lee', o.push.lee], ['mail to Lee', o.mail(s.lee)], ['webhook', o.hook], ['Slack', o.slack]] as const) {
      assert.doesNotMatch(text, SECRET, `${way}, ${when}`)
      assert.match(text, /zzopen/, `${way} works, ${when}`)
    }
  }

  it('a page everyone sees goes out every way: the ways of this test work', async () => {
    const s = await scene()
    await s.say(s.secret, 'zzsaid')
    await s.say(s.open, 'hello')
    await send(s.ws, s.people)
    const o = s.out()
    for (const text of [o.push.kim, o.push.lee, o.mail(s.kim), o.mail(s.lee), o.hook, o.slack]) assert.match(text, /zzsecret/)
  })

  it('written before the limit and still waiting: not sent to those who no longer see it, nor to a channel', async () => {
    const s = await scene()
    await s.say(s.secret, 'zzsaid')
    await s.say(s.open, 'hello')
    // everything is in its queue, nothing has gone out
    await engine.flushNotifications()
    await webhooks.flushWebhookEmits()
    await s.limit()
    await send(s.ws, s.people)
    const o = s.out()
    nothingSecret(o, s, 'queued before')
    assert.match(o.push.kim, /zzsecret/)
    assert.match(o.mail(s.kim), /zzsecret/)
    // the bell too, its count as well
    const bell = await ok(s.lee, 'GET', '/notifications')
    assert.doesNotMatch(JSON.stringify(bell), SECRET)
    assert.equal(bell.unread, 1, 'only the open page counts')
  })

  it('written after the limit: mentioned or not, only those who see the page hear of it', async () => {
    const s = await scene()
    await s.limit()
    await s.say(s.secret, 'zzsaid')
    await s.page('zzsecret two', s.folder)
    await s.say(s.open, 'hello')
    await send(s.ws, s.people)
    const o = s.out()
    nothingSecret(o, s, 'after')
    assert.match(o.push.kim, /zzsecret/)
    const [n] = (await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE page_id = ${s.secret} AND user_id IN (${s.lee.id}, ${s.guest.id})`)) as unknown as { n: number }[]
    assert.equal(n.n, 0, 'nothing is written for them either')
  })

  it('what an AI connection changes on a limited page is in no channel and in no summary of others', async () => {
    const s = await scene()
    await s.limit()
    const mcp = await h.connectMcp(apps.app, s.kim, await h.mintToken(s.kim, 'notes', 'Kimbot'))
    for (const p of [s.secret, s.open]) {
      const r = await mcp.tool('update_page', { pageId: p, mode: 'append', markdown: `zz${p === s.secret ? 'said' : 'open'} by a bot` })
      assert.ok(!r.isError, r.text)
    }
    await mcp.close()
    await drainChangeLog()
    await s.say(s.open, 'hello')
    await send(s.ws, s.people)
    nothingSecret(s.out(), s, 'agent work')
  })

  it('every event there is for a webhook and for Slack: nothing about the page, queued before the limit or after', async () => {
    const s = await scene()
    // changes of a page, collected for hooks that watch a folder or a page
    for (const [name, pageId] of [['folder', s.folder], ['open', s.open]] as const) await ok(s.owner, 'POST', `/workspaces/${s.ws}/webhooks`, { url: `${base}/hook?of=${name}`, kind: 'generic', events: ['page_updated'], target: { pageId, subtree: true } })
    const { WEBHOOK_EVENTS } = await import('@inkling/shared')
    const mcp = await h.connectMcp(apps.app, s.owner, await h.mintToken(s.owner, 'notes', 'Ownerbot'))
    const all = async (round: string) => {
      for (const pageId of [s.secret, s.open]) {
        const [c] = (await db.execute(sql`INSERT INTO comments (page_id, author_id, block_id, thread_id, body) VALUES (${pageId}, ${s.owner.id}, 'b', gen_random_uuid(), ${pageId === s.secret ? 'zzsaid' : 'hello'}) RETURNING id`)) as unknown as { id: string }[]
        for (const type of WEBHOOK_EVENTS) {
          if (type === 'page_updated') continue // the edit below
          webhooks.emitWebhookEvent({ type, workspaceId: s.ws, pageId, pageIds: [pageId], actorId: s.owner.id, commentId: c.id, mentionedUserIds: [s.lee.id], field: 'Who', key: `${round}${type}${pageId}` })
        }
        for (const [kind, reason] of [['doc_mention', 'direct'], ['task_assigned', 'direct'], ['approval_request', 'direct'], ['comment_reply', 'direct'], ['comment_mention', 'direct']] as const) {
          engine.notify({ workspaceId: s.ws, pageId, actorId: s.owner.id, via: null, recipients: [{ userId: s.lee.id, kind, reason }, { userId: s.kim.id, kind, reason }], commentId: c.id, anchor: 'x', excerpt: pageId === s.secret ? 'zzsaid' : 'hello' })
        }
        const e = await mcp.tool('update_page', { pageId, mode: 'append', markdown: `## ${pageId === s.secret ? 'zzsaid' : 'zzopen'} ${round}` })
        assert.ok(!e.isError, e.text)
      }
      await engine.flushNotifications()
      await webhooks.flushWebhookEmits()
      await drainChangeLog()
    }
    const due = () => db.execute(sql`UPDATE outbox SET available_at = now() WHERE state = 'pending' AND workspace_id = ${s.ws}`)
    await all('before')
    await s.limit()
    await due()
    await send(s.ws, s.people)
    const first = s.out()
    nothingSecret(first, s, 'all events, queued before')
    await all('after')
    await due()
    await send(s.ws, s.people)
    const second = s.out()
    nothingSecret(second, s, 'all events, after')
    await mcp.close()
    const types = new Set((first.hook + second.hook).match(/"type":"\w+"/g)?.map((x) => x.slice(8, -1)))
    assert.deepEqual(WEBHOOK_EVENTS.filter((t) => !types.has(t)), [], 'each event went out for the open page')
  })

  it('asked from Slack: the command finds it for nobody without a role, a pasted link shows nothing', async () => {
    const s = await scene()
    const { reindexPageChunks } = await import('./context/chunkIndex')
    for (const [p, w] of [[s.secret, 'zzsaid'], [s.open, 'zzopen']] as const) {
      const blocks = [{ id: 'p', type: 'paragraph', content: [{ type: 'text', text: `aardvark ${w}`, styles: {} }] }] as never
      await reindexPageChunks(p, blocks, { log: false })
      await db.execute(sql`INSERT INTO page_texts (page_id, text) VALUES (${p}, ${`aardvark ${w}`}) ON CONFLICT (page_id) DO UPDATE SET text = EXCLUDED.text`)
    }
    for (const [slackId, u] of [['U0LEE', s.lee], ['U0KIM', s.kim]] as const) await db.execute(sql`INSERT INTO slack_user_links (workspace_id, team_id, slack_user_id, user_id, method) VALUES (${s.ws}, 'T0TEAM01', ${slackId}, ${u.id}, 'link')`)
    await s.limit()
    const { slackSignature } = await import('./slack/signature')
    const ask = async (path: string, body: string, type: string) => {
      const ts = String(Math.floor(Date.now() / 1000))
      const r = await apps.more.inject({ method: 'POST', url: `/api/slack/w/${s.ws}/${path}`, payload: body, headers: { 'content-type': type, 'x-slack-request-timestamp': ts, 'x-slack-signature': slackSignature('a1b2c3d4e5f60718293a4b5c6d7e8f90', ts, body) } })
      assert.equal(r.statusCode, 200, r.body)
      return r.body
    }
    const command = (user: string) => ask('commands', new URLSearchParams({ team_id: 'T0TEAM01', user_id: user, command: '/inkling', text: 'aardvark', trigger_id: `${Date.now()}.${Math.random()}` }).toString(), 'application/x-www-form-urlencoded')
    const [lee, kim] = [await command('U0LEE'), await command('U0KIM')]
    assert.match(lee, /zzopen/)
    assert.doesNotMatch(lee, SECRET)
    assert.match(kim, /zzsecret/)
    const link = (p: string) => ({ url: `https://notes.example.com/w/${s.ws}/p/${p}` })
    await ask('events', JSON.stringify({ type: 'event_callback', team_id: 'T0TEAM01', event_id: `Ev${Date.now()}`, event: { type: 'link_shared', channel: 'C0ANY', message_ts: '1700000000.000100', links: [link(s.secret), link(s.open)] } }), 'application/json')
    await slack.flushSlack()
    const shown = s.out().slack
    assert.match(shown, /zzopen/)
    assert.doesNotMatch(shown, SECRET)
  })

  it('a reminder about a row goes only to assignees who may see the row', async () => {
    const s = await scene()
    const today = localTodayISO()
    const table = (await ok(s.owner, 'POST', '/pages', { workspaceId: s.ws, title: 'zzvault table', kind: 'collection', parentId: s.folder })).page.id
    await db.execute(sql`INSERT INTO collections (page_id, fields) VALUES (${table}, ${JSON.stringify([{ id: 'due', name: 'Due', type: 'date' }, { id: 'who', name: 'Who', type: 'person' }, { id: 'who2', name: 'Second', type: 'person' }])}::jsonb) ON CONFLICT (page_id) DO UPDATE SET fields = EXCLUDED.fields`)
    const [row] = (await db.execute(sql`INSERT INTO pages (workspace_id, parent_id, title, created_by, props) VALUES (${s.ws}, ${table}, 'zzsecret row', ${s.lee.id}, ${JSON.stringify({ due: today, who: s.kim.id, who2: s.lee.id })}::jsonb) RETURNING id, scope`)) as unknown as { id: string; scope: string }[]
    await s.limit()
    await db.execute(sql`INSERT INTO page_tasks (page_id, workspace_id, block_id, text, due) VALUES (${s.secret}, ${s.ws}, 't', 'zzsaid task', ${today})`)
    await scanDueReminders(() => {})
    const rows = (await db.execute(sql`SELECT user_id AS who, page_id AS page FROM notifications WHERE type = 'reminder' AND page_id IN (${row.id}, ${s.secret}) ORDER BY 1`)) as unknown as { who: string; page: string }[]
    assert.deepEqual(new Set(rows.map((r) => r.who)), new Set([s.kim.id, s.owner.id]))
    assert.ok(!rows.some((r) => r.who === s.lee.id), 'not even the one who made the row')
  })
})
