/**
 * Test-only: every read of the server, asked as different people (docs/adr/3011-*). `makeWorld` builds one
 * workspace in which each page has a word of its own in its title, text, tag, task, comment, file and so on;
 * `reads` asks every GET route, the POST routes that read and the public ones; `pagesIn` says which pages an
 * answer tells of. Used by scripts/sight-compare.ts (the same database read by two versions of the code) and by
 * the page limit suites. Never imported by production code; import it lazily (it opens the database).
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { ZodError } from 'zod'
import * as h from './mcpTools/testHarness'
import { db } from './db/index'
import { env } from './env'
import { AppError } from './errors'
import { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } from './oauth'

export type User = Awaited<ReturnType<typeof h.makeUser>>
export interface Route {
  method: string
  url: string
  app: FastifyInstance
}

/** The app of the tool suites, and the route modules it leaves out. */
export async function sweepApps(): Promise<{ app: FastifyInstance; more: FastifyInstance; routes: Route[]; close: () => Promise<void> }> {
  if (process.env.DATA_DIR) mkdirSync(path.join(process.env.DATA_DIR, 'uploads'), { recursive: true })
  const app = await h.buildTestApp()
  const more: FastifyInstance = (await import('fastify')).default()
  await more.register(import('@fastify/cookie'))
  await more.register(import('@fastify/multipart'))
  more.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { ...(err.details ?? {}), code: err.code, message: err.message } })
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION', message: err.issues.map((i) => i.message).join('; ') } })
    const status = (err as { statusCode?: number }).statusCode
    if (status && status < 500) return reply.code(status).send({ error: { code: 'VALIDATION', message: String((err as Error).message) } })
    console.error(err)
    return reply.code(500).send({ error: { code: 'INTERNAL', message: String(err) } })
  })
  await more.register(
    async (api) => {
      const add = async (m: Promise<Record<string, unknown>>, fn: string) => ((await m)[fn] as (a: FastifyInstance) => Promise<void>)(api)
      await add(import('./routes/sync'), 'registerSyncRoutes')
      await add(import('./routes/bookmarks'), 'registerBookmarkRoutes')
      await add(import('./routes/pageAccess'), 'registerPageAccessRoutes')
      if (existsSync(new URL('./routes/roles.ts', import.meta.url))) await add(import('./routes/roles'), 'registerRoleRoutes')
      await add(import('./routes/notificationSettings'), 'registerNotificationSettingsRoutes')
      await add(import('./routes/webhooks'), 'registerWebhookRoutes')
      await add(import('./routes/notion'), 'registerNotionRoutes')
      await add(import('./routes/slack'), 'registerSlackRoutes')
      await add(import('./routes/linkPreview'), 'registerLinkPreviewRoutes')
      await add(import('./routes/ical'), 'registerIcalApiRoutes')
      await add(import('./routes/automations'), 'registerAutomationRoutes')
      await add(import('./routes/forms'), 'registerFormRoutes')
      await add(import('./routes/public'), 'registerPublicRoutes')
      ;(await import('./quota/usage')).registerUsageRoute(api)
      await add(import('./routes/admin'), 'registerAdminRoutes')
      await add(import('./backup/routes'), 'registerBackupRoutes')
      await add(import('./plugins/routes'), 'registerPluginRoutes')
      await add(import('./routes/twoFactor'), 'registerTwoFactorRoutes')
      await add(import('./routes/auth'), 'registerAuthRoutes')
      ;(await import('./version')).registerVersionRoutes(api)
    },
    { prefix: '/api' },
  )
  // outside /api: the calendar feed, files, and what a link preview of a public page says
  if (!process.env.WEB_DIST) {
    const dist = path.join(process.env.DATA_DIR ?? '/tmp', 'web')
    mkdirSync(dist, { recursive: true })
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>Inkling</title></head><body></body></html>')
    env.webDist = dist
  }
  await (await import('./routes/ical')).registerIcalFeedRoute(more)
  await (await import('./routes/shareMeta')).registerShareMetaRoutes(more)
  await more.ready()
  return {
    app,
    more,
    routes: [...routesOf(app), ...routesOf(more)],
    close: async () => {
      await app.close()
      await more.close()
    },
  }
}

function routesOf(a: FastifyInstance): Route[] {
  const out: Route[] = []
  const stack: string[] = []
  for (const line of a.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│ ]*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line)
    if (!m) continue
    stack.length = m[1].length / 4
    stack.push(m[2])
    for (const method of (m[3] ?? '').split(', ').filter(Boolean)) if (method !== 'HEAD' && method !== 'OPTIONS') out.push({ method, url: stack.join(''), app: a })
  }
  return out
}

export const bare = (url: string) => url.replace(/^\/api(?=\/)/, '')

// ---------------------------------------------------------------------------
// the world
// ---------------------------------------------------------------------------

/** The pages of the world. `in`: the key of the parent. */
export const PAGES = {
  home: { kind: 'doc', by: 'owner' },
  folder: { kind: 'folder', by: 'owner' },
  plan: { kind: 'doc', in: 'folder', by: 'member' },
  planDeep: { kind: 'doc', in: 'plan', by: 'member' },
  vault: { kind: 'folder', by: 'owner' },
  pay: { kind: 'doc', in: 'vault', by: 'owner' },
  payDeep: { kind: 'doc', in: 'pay', by: 'member' },
  payBin: { kind: 'doc', in: 'vault', by: 'owner' },
  staff: { kind: 'collection', in: 'vault', by: 'owner' },
  staffRow: { kind: 'row', in: 'staff', by: 'owner' },
  board: { kind: 'collection', by: 'owner' },
  boardRow: { kind: 'row', in: 'board', by: 'owner' },
  boardSecret: { kind: 'row', in: 'board', by: 'owner' },
  site: { kind: 'folder', by: 'owner' },
  siteDoc: { kind: 'doc', in: 'site', by: 'owner' },
  siteInner: { kind: 'doc', in: 'site', by: 'owner' },
  rules: { kind: 'doc', by: 'owner' },
  ofOwner: { kind: 'doc', by: 'owner', mine: true },
  ofMember: { kind: 'doc', by: 'member', mine: true },
  ofOther: { kind: 'doc', by: 'other', mine: true },
  noAi: { kind: 'doc', by: 'owner' },
  noAiDeep: { kind: 'doc', in: 'noAi', by: 'owner' },
} as const satisfies Record<string, { kind: 'doc' | 'folder' | 'collection' | 'row'; in?: string; by: 'owner' | 'member' | 'other'; mine?: true }>
export type PageKey = keyof typeof PAGES
export const KEYS = Object.keys(PAGES) as PageKey[]

export interface World {
  ws: string
  people: Record<'owner' | 'admin' | 'member' | 'other' | 'guest' | 'outsider' | 'operator', User>
  /** The member's API token and the token of an MCP connection. */
  token: string
  mcp: string
  id: Record<PageKey, string>
  /** The word only this page has. */
  word: Record<PageKey, string>
  /** Rows of other tables that hang on the pages. */
  hang: Record<string, string>
  share: { doc: string; folder: string }
}

export type Json = Record<string, any>

export async function makeWorld(apps: { app: FastifyInstance; more: FastifyInstance }): Promise<World> {
  const people = {
    owner: await h.makeUser('Owner'),
    admin: await h.makeUser('Admin'),
    member: await h.makeUser('Member'),
    other: await h.makeUser('Other'),
    guest: await h.makeUser('Guest'),
    outsider: await h.makeUser('Outsider'),
    // an administrator of the server who is in none of its workspaces
    operator: await h.makeUser('Operator'),
  }
  const ws = (await h.makeWorkspace(people.owner, [people.admin, people.member, people.other])).id
  await db.execute(sql`UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ${ws} AND user_id = ${people.admin.id}`)
  const tag = randomBytes(3).toString('hex')
  const word = Object.fromEntries(KEYS.map((k) => [k, `zq${tag}${k.toLowerCase()}q`])) as Record<PageKey, string>
  const id = {} as Record<PageKey, string>
  const hang: Record<string, string> = {}

  const ask = async (u: User, method: string, url: string, payload?: unknown, a = apps.app): Promise<Json> => {
    const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? (r.json() as Json) : {}
  }
  const one = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { id: string }[])[0]?.id

  const bots = new Map<string, Awaited<ReturnType<typeof h.connectMcp>>>()
  for (const who of ['owner', 'member', 'other'] as const) {
    bots.set(who, await h.connectMcp(apps.app, people[who], await h.mintToken(people[who], 'notes', `Bot of ${who}`), { user: { ...people[who], via: 'Setup' } }))
  }
  const run = async (who: string, tool: string, args: Json) => {
    const r = await bots.get(who)!.tool(tool, args)
    if (r.isError) throw new Error(`${tool}: ${r.text}`)
    return r.text
  }
  const uuid = (text: string) => /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(text)![0]

  for (const k of KEYS) {
    const p: { kind: string; in?: string; by: 'owner' | 'member' | 'other'; mine?: true } = PAGES[k]
    const w = word[k]
    const parentId = p.in ? id[p.in as PageKey] : undefined
    if (p.kind === 'doc') {
      const text = `## ${w} plan\n\nkey ${w} value #${w}tag\n\n- [ ] ${w} task 📅 2026-12-30\n\n[[${w} nowhere]]\n`
      id[k] = uuid(await run(p.by, 'create_page', { workspaceId: ws, title: `${w} title`, markdown: text, ...(parentId ? { parentId } : p.mine ? { private: true } : {}) }))
    } else if (p.kind === 'folder') {
      id[k] = (await ask(people[p.by], 'POST', '/pages', { workspaceId: ws, kind: 'folder', title: `${w} title`, ...(parentId ? { parentId } : {}) })).page.id
    } else if (p.kind === 'collection') {
      const fields: Json[] = [{ name: 'Note', type: 'text' }, { name: 'Amount', type: 'number' }, { name: 'When', type: 'date' }, { name: 'Who', type: 'person' }]
      if (k === 'board') fields.push({ name: 'Link', type: 'relation', target: id.staff })
      id[k] = uuid(await run(p.by, 'create_collection', { workspaceId: ws, title: `${w} title`, fields, ...(parentId ? { parentId } : {}) }))
    } else {
      id[k] = (await ask(people[p.by], 'POST', `/pages/${parentId}/collection/rows`, { title: `${w} title` })).row.id
      const defs = (await ask(people.owner, 'GET', `/pages/${parentId}/collection`)).collection.fields as { id: string; name: string }[]
      const f = (name: string) => defs.find((x) => x.name === name)?.id
      const props: Json = { [f('Note')!]: `${w} cell`, [f('Amount')!]: 100 + KEYS.indexOf(k), [f('When')!]: '2026-12-30', [f('Who')!]: people.member.id }
      if (k === 'boardRow') props[f('Link')!] = [id.staffRow]
      await ask(people[p.by], 'PATCH', `/pages/${id[k]}/props`, { props })
    }
  }
  // links by id, under words of their own: nothing of the other page is written on this one
  await run('owner', 'update_page', { pageId: id.home, mode: 'append', markdown: KEYS.filter((k) => k !== 'home').map((k) => `see [other](/w/${ws}/p/${id[k]})`).join('\n\n') })
  await run('owner', 'create_chart', { pageId: id.home, collectionId: id.staff, kind: 'bar', groupBy: 'Note' })

  // what hangs on pages, by somebody who sees them
  for (const k of KEYS) {
    const p = PAGES[k] as { kind: string; by: 'owner' | 'member' | 'other' }
    const w = word[k]
    if (p.kind === 'doc') {
      await ask(people[p.by], 'POST', `/pages/${id[k]}/comments`, { body: `${w} remark`, blockId: 'b' })
      hang[`${k}.thread`] = await one(sql`SELECT id FROM comments WHERE page_id = ${id[k]} LIMIT 1`)
      await run(p.by, 'upload_file', { pageId: id[k], name: `${w}.txt`, text: `${w} in a file` })
      hang[`${k}.file`] = await one(sql`SELECT id FROM files WHERE page_id = ${id[k]} LIMIT 1`)
      await run(p.by, 'patch_section', { pageId: id[k], section: `${w}-plan`, markdown: `${w} suggested`, mode: 'append', suggest: true })
      hang[`${k}.suggestion`] = await one(sql`SELECT id FROM section_suggestions WHERE page_id = ${id[k]} LIMIT 1`)
      // old enough for GET /workspaces/:id/old-suggestions (docs/adr/3140-*)
      await db.execute(sql`UPDATE section_suggestions SET created_at = now() - interval '20 days' WHERE id = ${hang[`${k}.suggestion`]}`)
      await ask(people[p.by], 'PATCH', `/pages/${id[k]}`, { aliases: [`${w} alias`], dateProperty: { value: '2026-12-30' } })
      await ask(people[p.by], 'POST', `/pages/${id[k]}/verification`, { expiresInDays: 30, note: `${w} checked` })
    }
    await ask(people[p.by], 'POST', '/later', { kind: 'page', pageId: id[k] })
    await ask(people[p.by], 'POST', `/pages/${id[k]}/bookmark`, {}, apps.more)
  }
  // things people keep about pages they can see now, whatever becomes of the pages later
  for (const who of ['admin', 'member', 'other'] as const) {
    for (const k of KEYS) {
      if ((PAGES[k] as { mine?: true }).mine) continue
      await ask(people[who], 'POST', '/later', { kind: 'page', pageId: id[k] }).catch(() => ({}))
      await ask(people[who], 'POST', `/pages/${id[k]}/bookmark`, {}, apps.more).catch(() => ({}))
      await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, workspace_id, actor_id, excerpt) VALUES (${people[who].id}, 'doc_mention', ${id[k]}, ${ws}, ${people.owner.id}, ${`${word[k]} said`})`)
    }
    await ask(people[who], 'PUT', '/me/notification-settings', {}, apps.more).catch(() => ({}))
  }
  hang.notification = await one(sql`SELECT id FROM notifications WHERE page_id = ${id.pay} AND user_id = ${people.member.id} LIMIT 1`)
  await ask(people.owner, 'PATCH', `/pages/${id.pay}`, { title: `${word.pay} later title` })
  hang.view = await one(sql`SELECT id FROM collection_views WHERE page_id = ${id.staff} LIMIT 1`)
  hang.boardView = await one(sql`SELECT id FROM collection_views WHERE page_id = ${id.board} LIMIT 1`)
  hang.rowTemplate = (await ask(people.owner, 'POST', `/pages/${id.staff}/collection/row-templates`, { name: `${word.staff} form` })).template.id
  hang.template = (await ask(people.owner, 'POST', `/workspaces/${ws}/templates`, { name: 'A plain template', fromPageId: id.home })).template.id
  await ask(people.owner, 'PUT', `/pages/${id.rules}/agent-instructions`, { mode: 'always' })
  await ask(people.owner, 'PUT', `/pages/${id.noAi}/ai-access`, { level: 'none' })
  await ask(people.owner, 'PUT', `/pages/${id.folder}/access`, { userId: people.member.id, level: 'full' }, apps.more).catch(() => ({}))
  // the guest is shared a folder with one of the later limited pages' kind in it, and a database
  for (const k of ['site', 'board'] as const) await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${id[k]}, ${people.guest.id}, 'comment')`)
  await db.execute(sql`INSERT INTO workspace_acl_versions (workspace_id, version) VALUES (${ws}, 1) ON CONFLICT (workspace_id) DO UPDATE SET version = workspace_acl_versions.version + 1`)
  // a page in the trash
  await ask(people.owner, 'DELETE', `/pages/${id.payBin}`)
  // public: one page and one folder
  const pub = async (k: PageKey) => {
    const r = await ask(people.owner, 'POST', `/pages/${id[k]}/share`, {})
    return String(r.shareToken ?? r.token ?? /\/s\/([\w-]+)/.exec(JSON.stringify(r))?.[1])
  }
  const share = { doc: await pub('home'), folder: await pub('site') }
  const { drainChangeLog } = await import('./context/changeLog')
  await drainChangeLog()
  hang.snapshot = await one(sql`SELECT id FROM page_snapshots WHERE page_id = ${id.pay} LIMIT 1`)
  hang.seq = String(await one(sql`SELECT max(seq)::text AS id FROM page_changes WHERE page_id = ${id.pay}`))
  hang.later = await one(sql`SELECT id FROM later_items WHERE page_id = ${id.pay} AND user_id = ${people.member.id} LIMIT 1`)
  hang.ical = /\/ical\/([\w-]+)\.ics/.exec((await ask(people.member, 'POST', '/me/ical', {}, apps.more)).ical.url)![1]
  await everyReference({ ws, people, id, word, hang }, ask, apps.more, one)
  await db.execute(sql`UPDATE users SET is_admin = true WHERE id = ${people.operator.id}`)
  for (const b of bots.values()) await b.close()
  const token = (await ask(people.member, 'POST', '/tokens', { name: 'sweep', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret as string
  return { ws, people, token, mcp: await h.mintToken(people.member, 'notes', 'Reader'), id, word, hang, share }
}

/**
 * One row of every kind that names a page, about a page that is limited later (pageLimitLeaks.db.test.ts compares with the columns
 * the database has): a setting, a schedule, an invitation, a run, a list of somebody's own. What such a row is shown as is asked by `reads`.
 */
async function everyReference(
  { ws, people, id, word, hang }: Pick<World, 'ws' | 'people' | 'id' | 'word' | 'hang'>,
  ask: (u: User, method: string, url: string, payload?: unknown, a?: FastifyInstance) => Promise<Json>,
  more: FastifyInstance,
  one: (q: ReturnType<typeof sql>) => Promise<string>,
): Promise<void> {
  const { owner, member, other } = people
  const run = (q: ReturnType<typeof sql>) => db.execute(q)
  const fieldsOf = async (k: PageKey) => (await ask(owner, 'GET', `/pages/${id[k]}/collection`)).collection.fields as Json[]
  const month = new Date().toISOString().slice(0, 7)

  // settings that name a place
  await ask(owner, 'PUT', `/workspaces/${ws}/settings/agent-default-parent`, { pageId: id.vault })
  await run(sql`INSERT INTO page_rotations (page_id, mode, current_page_id, current_key) VALUES (${id.plan}, 'month', ${id.planDeep}, ${month})`)
  await ask(owner, 'PUT', `/pages/${id.vault}/divider`, { on: true })
  await ask(owner, 'PUT', `/pages/${id.vault}/ai-access`, { target: 'section', level: 'suggest' })
  hang.webhook = await one(sql`INSERT INTO workspace_webhooks (workspace_id, kind, url, events, target_page_id, created_by) VALUES (${ws}, 'generic', 'https://hooks.example.com/x', '["comment"]', ${id.pay}, ${owner.id}) RETURNING id`)

  await ask(owner, 'PATCH', `/pages/${id.home}/share`, { includeCharts: true })
  await run(sql`INSERT INTO page_rotations (page_id, mode) VALUES (${id.pay}, 'month') ON CONFLICT DO NOTHING`)
  for (const k of ['home', 'plan'] as const) await run(sql`INSERT INTO page_links (source_page_id, target_page_id, sections) VALUES (${id.pay}, ${id[k]}, '[{"h":"x"}]') ON CONFLICT DO NOTHING`)

  // databases: what is stored about rows, and about another database
  const board = await fieldsOf('board')
  const [link, note, text] = [board.find((f) => f.name === 'Link')!.id, (await fieldsOf('staff')).find((f) => f.name === 'Note')!.id, board.find((f) => f.name === 'Note')!.id] as string[]
  Object.assign(hang, { linkField: link, noteField: text })
  await ask(owner, 'PUT', `/pages/${id.board}/collection/fields`, {
    fields: [...board, { id: 'rolled', name: 'Notes there', type: 'rollup', rollup: { relationFieldId: link, targetFieldId: note, fn: 'showUnique' } }, { id: 'ballot', name: 'Ballot', type: 'votes' }],
  })
  await ask(owner, 'POST', `/pages/${id.board}/collection/views`, { name: 'Linked', type: 'table', config: { filters: [{ fieldId: link, op: 'eq', value: id.staffRow }] } })
  hang.boardTemplate = (await ask(owner, 'POST', `/pages/${id.board}/collection/row-templates`, { name: 'Linked too', props: { [link]: [id.staffRow] } })).template.id
  hang.rule = (await ask(owner, 'POST', `/collections/${id.board}/automations`, {
    name: 'Copy', trigger: { type: 'rowAdded' }, condition: { mode: 'and', items: [{ fieldId: link, op: 'eq', value: id.staffRow }] }, actions: [{ type: 'addRow', collectionId: id.staff, title: 'x' }, { type: 'setFields', props: { [text]: 'x' } }],
  }, more)).automation.id
  hang.staffRule = await one(sql`INSERT INTO collection_automations (collection_id, workspace_id, name, trigger, created_by) VALUES (${id.staff}, ${ws}, 'There', '{"type":"rowAdded"}', ${owner.id}) RETURNING id`)
  for (const [rule, row] of [[hang.rule, id.boardSecret], [hang.rule, id.boardRow], [hang.staffRule, id.staffRow]]) await run(sql`INSERT INTO automation_runs (automation_id, row_id, status, actor_id) VALUES (${rule}, ${row}, 'ok', ${owner.id})`)
  // one that failed on a row everyone sees: what it says was written for its author; and one from before there were two texts
  for (const [shown, as] of [['this action was refused (PAGE_LOCKED)', owner.id], [null, null]]) {
    await run(sql`INSERT INTO automation_runs (automation_id, row_id, status, failed_action, error, error_shown, ran_as, actor_id) VALUES (${hang.rule}, ${id.boardRow}, 'failed', 0, ${`"${word.staff} title" (${id.staff}) is locked for editing (PAGE_LOCKED)`}, ${shown}, ${as}, ${owner.id})`)
  }
  // one change of both rows of the database, and what an agent asked and holds there
  await ask(owner, 'PATCH', `/pages/${id.board}/collection/rows/batch`, { rows: [id.boardRow, id.boardSecret].map((x) => ({ id: x, props: { [text]: `${x === id.boardRow ? word.boardRow : word.boardSecret} cell now` } })) })
  await (await import('./context/changeLog')).drainChangeLog()
  hang.call = await one(sql`SELECT call_id AS id FROM row_changes WHERE page_id = ${id.boardSecret} ORDER BY id DESC LIMIT 1`)
  for (const k of ['boardRow', 'boardSecret', 'staffRow'] as const) {
    const t = await one(sql`INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body, via_client) SELECT x, ${id[k]}, 'b', x, ${member.id}, ${`${word[k]} asked`}, 'Bot' FROM gen_random_uuid() x RETURNING id`)
    await run(sql`INSERT INTO comment_questions (thread_id, user_id, connection, client, options, others) VALUES (${t}, ${member.id}, 'token:x', 'Bot', ${JSON.stringify([`${word[k]} yes`])}::jsonb, ${`{${other.id}}`}::uuid[])`)
    for (const [type, group] of [['agent_question', `aq:${t}`], ['question_answer', null]]) await run(sql`INSERT INTO notifications (user_id, type, page_id, workspace_id, comment_id, group_key, excerpt) VALUES (${member.id}, ${type}, ${id[k]}, ${ws}, ${t}, ${group}, ${`${word[k]} asked`})`)
  }
  // what one agent of the member did (docs/adr/3221-*), and how tasks ended (docs/adr/3220-*)
  for (const [k, of] of [['boardRow', 'board'], ['boardSecret', 'board'], ['staffRow', 'staff']] as [PageKey, PageKey][]) {
    for (const kind of ['cells', 'claim_taken', 'claim_released', 'claim_taken', 'ended_failed']) {
      await run(sql`INSERT INTO row_changes (page_id, collection_id, call_id, kind, cells, actor_id, via, conn, source) VALUES (${id[k]}, ${id[of]}, gen_random_uuid(), ${kind}, ${kind === 'cells' ? JSON.stringify({ title: ['x', word[k], 'title'] }) : null}::jsonb, ${member.id}, 'Bot', 'token:x', 'mcp')`)
    }
    await run(sql`INSERT INTO notifications (user_id, type, page_id, workspace_id, excerpt) VALUES (${member.id}, 'task_ended', ${id[k]}, ${ws}, 'failed asked')`)
  }
  for (const k of ['home', 'pay', 'vault', 'planDeep'] as const) {
    await run(sql`INSERT INTO page_changes (workspace_id, page_id, anchor, heading_path, kind, scope, actor_id, via_client) VALUES (${ws}, ${id[k]}, 'plan', ${`${word[k]} plan`}, 'modified', 'shared', ${member.id}, 'Bot')`)
  }
  for (const [k, row] of [['board', 'boardSecret'], ['staff', 'staffRow']] as [PageKey, PageKey][]) await run(sql`INSERT INTO row_votes (page_id, collection_id, field_id, user_id) VALUES (${id[row]}, ${id[k]}, 'ballot', ${owner.id})`)
  await run(sql`INSERT INTO collection_sheet_syncs (page_id, workspace_id, url, key_column, created_by) VALUES (${id.staff}, ${ws}, 'https://docs.google.com/spreadsheets/d/x/edit', 'A', ${owner.id})`)

  // rules learned on goals that are limited later, and one for a place that is; one still proposed (docs/adr/3225-*)
  for (const [goal, place] of [['boardSecret', null], ['staffRow', 'staff'], ['home', 'vault']] as [PageKey, PageKey | null][]) {
    await run(sql`INSERT INTO agent_rules (workspace_id, state, text, said, goal_id, scope_page_id, item, author_id, via, decided_by) VALUES (${ws}, 'on', ${`${word[place === 'vault' ? 'vault' : goal]} is a rule`}, ${`${word[place === 'vault' ? 'vault' : goal]} said`}, ${id[goal]}, ${place && id[place]}, 0, ${owner.id}, 'Bot', ${owner.id})`)
  }
  await run(sql`INSERT INTO section_suggestions (workspace_id, page_id, anchor, markdown, mode, origin, author_id, via, connection, run_id, from_goal, created_at) VALUES (${ws}, ${id.rules}, '', ${`${word.boardSecret} proposed`}, 'page_append', 'lock', ${owner.id}, 'Bot', 'token:y', ${id.boardSecret}, true, now() - interval '20 days')`)

  // written from pages that are limited later, and a page of those written from an open one (docs/adr/3160-*)
  for (const [on, from] of [['boardRow', 'staffRow'], ['boardRow', 'pay'], ['home', 'pay'], ['pay', 'home'], ['boardSecret', 'pay']] as [PageKey, PageKey][]) {
    await run(sql`INSERT INTO write_basis (page_id, source_id, source_anchor, said, call_id) VALUES (${id[on]}, ${id[from]}, ${on === 'home' ? `${word.pay}-plan` : null}, ${from === 'pay' ? '' : 'x'}, gen_random_uuid())`)
  }

  // what people have about a page from when they saw it
  for (const u of [member, other]) {
    for (const k of ['vault', 'pay', 'planDeep'] as const) await ask(u, 'PUT', `/pages/${id[k]}/subscription`, { level: 'all' }, more)
    await run(sql`INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) VALUES (${u.id}, ${hang['pay.thread']}, ${id.pay}, ${ws}, 'manual') ON CONFLICT DO NOTHING`)
    await run(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${id.payDeep}, ${u.id}, 'full') ON CONFLICT DO NOTHING`)
    await run(sql`INSERT INTO user_onboarding (user_id, state) VALUES (${u.id}, ${JSON.stringify({ samples: { [ws]: { root: id.pay, ids: [id.pay], at: '' } } })}::jsonb) ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state`)
    await ask(u, 'POST', '/tokens', { name: 'Part', expiresInDays: 30, access: 'read', range: { kind: 'subtree', pageId: id.pay } })
    await ask(u, 'POST', '/agent-tokens', { name: 'Part too', expiresInDays: 30, access: 'read', range: { kind: 'subtree', pageId: id.pay } })
    await run(sql`INSERT INTO section_leases (page_id, anchor, workspace_id, user_id, connection, via, expires_at) VALUES (${id.pay}, ${`a${u.id.slice(0, 6)}`}, ${ws}, ${u.id}, 'token:x', 'Bot', now() + interval '1 hour')`)
    // a row somebody's agent works on, and one it stopped working on
    for (const [k, when] of [['boardSecret', '1 hour'], ['staffRow', '-1 hour']] as const) {
      await run(sql`INSERT INTO section_leases (page_id, anchor, workspace_id, user_id, connection, via, agent, expires_at) SELECT ${id[k]}, '(row)', ${ws}, ${u.id}, 'token:' || t.id, 'Bot', ${`${word[k]} worker`}, now() + ${when}::interval FROM api_tokens t WHERE t.user_id = ${u.id} LIMIT 1 ON CONFLICT DO NOTHING`)
    }
    await run(sql`INSERT INTO ai_access_requests (workspace_id, page_id, level, requested_by, via) VALUES (${ws}, ${id.pay}, 'append', ${u.id}, 'Bot') ON CONFLICT DO NOTHING`)
    await run(sql`INSERT INTO connection_taints (connection, source, page_id, workspace_id, fingerprint) VALUES (${`user:${u.id}`}, ${`page:${id.pay}`}, ${id.pay}, ${ws}, 'x') ON CONFLICT DO NOTHING`)
  }

  // invitations by mail: one to a page under what is limited later, one to that very page, and one to a page that is on the web
  for (const [name, k] of [['invite', 'pay'], ['inviteOwn', 'vault'], ['inviteOpen', 'site']] as const) {
    hang[name] = randomBytes(24).toString('base64url')
    await run(sql`INSERT INTO page_invites (page_id, email, level, token_hash, invited_by, expires_at) VALUES (${id[k]}, ${`${name}@example.com`}, 'view', ${createHash('sha256').update(hang[name]).digest('hex')}, ${owner.id}, now() + interval '7 days')`)
  }

  // kept by the server
  await run(sql`INSERT INTO agent_edit_policies (workspace_id, page_id, level) VALUES (${ws}, ${id.pay}, 'review')`)
  await run(sql`INSERT INTO page_access_overrides (page_id, subject, user_id, allow) VALUES (${id.pay}, 'user', ${other.id}, 1)`)
  await run(sql`INSERT INTO page_mentions (page_id, user_ids) VALUES (${id.pay}, ${JSON.stringify([member.id])}::jsonb) ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_former_titles (workspace_id, title_key, page_id, title) VALUES (${ws}, ${`${word.pay} once`}, ${id.pay}, ${`${word.pay} once`}) ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_ink (page_id, strokes) VALUES (${id.pay}, '[]') ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_reads (page_id, day, count) VALUES (${id.pay}, current_date, 3) ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO run_seen (user_id, page_id) VALUES (${member.id}, ${id.pay}) ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_review_scores (page_id, workspace_id, lambda, p_stale, score, due_on, computed_on) VALUES (${id.pay}, ${ws}, 1, 1, 9, '2026-01-01', '2026-01-01') ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_sync_hashes (page_id, revision, content_hash) VALUES (${id.pay}, 'x', 'x') ON CONFLICT DO NOTHING`)
  await run(sql`INSERT INTO page_chunk_vectors (page_id, text_hash, workspace_id, model, dims, embedding) VALUES (${id.pay}, 'x', ${ws}, 'x', 1, '{1}') ON CONFLICT DO NOTHING`)
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

/** Who asks: a person in the browser, one of the member's connections, or nobody signed in. */
export type Viewer = keyof World['people'] | 'token' | 'mcp' | 'public'
export const VIEWERS: Viewer[] = ['owner', 'admin', 'member', 'other', 'guest', 'outsider', 'operator', 'token', 'mcp', 'public']

export function headersOf(w: World, v: Viewer): Record<string, string> {
  if (v === 'public') return {}
  if (v === 'token') return { authorization: `Bearer ${w.token}` }
  if (v === 'mcp') return { authorization: `Bearer ${w.mcp}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET }
  return { cookie: w.people[v].cookie }
}

/** GET routes that are not asked by `reads`, and why. Every other one is, whatever it says it answers. */
export const NOT_READ: [RegExp, string][] = [
  [/^\/admin\/backups\/:id\/download$/, 'the whole database, for administrators of the server (docs/BACKUP.md)'],
  [/^\/auth\/(oidc|callback)(\/|$)/, 'goes to the sign-in provider'],
  [/^\/plugin-frame\//, 'the code of a plugin'],
  [/^\/(public|s|ical)\//, 'asked below, with the links there are'],
]

/** Reading routes that answer nobody in a test, and why. */
export const NEVER_ANSWERS: [string, string][] = [
  ['GET /link-preview', 'fetches a page of the web'],
  ['GET /oauth/authorize/info', 'needs a client that is asking for consent; it names what the person may choose'],
  ['GET /workspaces/invite-preview', 'needs the code of a workspace; it names the workspace'],
  ['GET /collection-views/:id/form-link', 'needs a form; the address of the form, no page'],
  ['GET /plugins/:id/pages/:pageId', 'needs an installed plugin; findVisiblePage as the person'],
  ['GET /plugins/:id/search', 'needs an installed plugin; asks GET /workspaces/:id/search as the person'],
  ['GET /plugins/:id/storage', 'what the plugin stored for the person'],
  ['GET /plugins/:id/storage/:key', 'what the plugin stored for the person'],
]

/** Columns that could name a page and never name a limited one, or whose content is not shown to anyone but the people named. */
export const NAMES_NO_HIDDEN_PAGE: Record<string, string> = {
  'agent_instructions.page_id': 'instructions cannot be limited (docs/adr/0975-*)',
  'collection_automations.trigger': 'an id in it is masked together with the condition and the actions',
  'collection_row_templates.props': 'links are not kept in a template',
  'oauth_codes.range_page_id': 'lives for a minute and is told to nobody',
  'outbox.payload': 'work on the way: judged when it is delivered (pageLimitOutward.db.test.ts)',
  'page_role_hidden_gone.page_id': 'pages that are gone, kept so that AI does not hear of them',
  'templates.content': 'text as it was typed; one made of a limited page is for its maker alone (docs/adr/3012-*)',
  'workspace_audit_events.before': 'for owners and admins',
  'workspace_list_groups.parent_id': 'a group of workspaces in a person\'s own list, inside another of theirs',
  ...Object.fromEntries(['page_changes', 'row_changes', 'section_leases'].map((t) => [`${t}.run_id`, 'the task a worker works for (docs/adr/3081-*): told as yes or no'])),
  ...Object.fromEntries(
    [
      'agent_edit_policies.connections', 'agent_edit_policies.modes', 'agent_instructions.apply_to', 'ai_access_requests.headings', 'collection_sheet_syncs.last_stats', 'comment_questions.options', 'oauth_clients.redirect_uris', 'page_ink.strokes',
      'page_links.sections', 'page_mentions.user_ids', 'page_role_access.headings', 'page_snapshots.step', 'pages.aliases', 'pages.properties', 'plugin_installs.approved_permissions', 'push_settings.kinds',
      'slack_integrations.events', 'templates.default_props', 'users.sidebar_prefs', 'workspace_webhooks.events',
    ].map((c) => [c, 'holds no page: people, words, strokes, kinds']),
  ),
}

export interface Answer {
  /** method and address with the ids of the world replaced by their names */
  what: string
  route: string
  status: number
  text: string
  asked: string
}

/** Asks everything there is to read, one request after the other. */
export async function* reads(apps: { routes: Route[]; app: FastifyInstance; more: FastifyInstance }, w: World, v: Viewer): AsyncGenerator<Answer> {
  const headers = headersOf(w, v)
  const { id, hang, ws, word } = w
  const some: PageKey[] = ['home', 'folder', 'plan', 'planDeep', 'vault', 'pay', 'payDeep', 'payBin', 'staff', 'staffRow', 'board', 'boardRow', 'boardSecret', 'site', 'siteInner', 'rules', 'ofOwner', 'ofMember', 'noAi']
  const QUERY: Record<string, string[]> = {
    '/search': [`q=${word.pay.slice(0, 8)}`, 'q=value', `q=title&workspaceId=${ws}`],
    '/context': [`q=${word.pay}`, 'q=key%20value%20plan', `q=title&workspaceId=${ws}`],
    '/pages/read': [`ids=${id.pay},${id.home},${id.staffRow}`],
    '/pages/agent-context': [`ids=${id.pay},${id.home},${id.payDeep}`],
    '/catch-up': [`since=${encodeURIComponent(new Date(Date.now() - 7 * 86_400_000).toISOString())}&advance=0`],
    '/workspaces/:id/search': [`q=${word.pay.slice(0, 8)}`, 'q=value', 'q=ta'],
    '/workspaces/:id/calendar': ['from=2026-12-01&to=2026-12-31'],
    '/workspaces/:id/agent-timeline': [w.people.member, w.people.other].map((u) => `userId=${u.id}&client=Bot&limit=100`),
    '/workspaces/:id/due': ['', 'from=2026-12-01&to=2026-12-31'],
    '/workspaces/:id/sync/changes': ['withheld=1'],
    '/workspaces/:id/tags/:tag/pages': [''],
    '/pages/:id/collection/query': ['', `filter=${encodeURIComponent('Amount > 5')}`, `filter=${encodeURIComponent(`Link ~ "${word.staffRow.slice(0, 9)}"`)}`, 'sort=Link'],
    '/pages/:id/collection/row-options': ['', `q=${word.staffRow.slice(0, 9)}`],
    '/pages/:id/section': [`ref=${encodeURIComponent(`${word.plan}-plan`)}`, `ref=${encodeURIComponent(`${word.pay}-plan`)}`],
    '/pages/:id/section-link': [`heading=${encodeURIComponent(`${word.plan} plan`)}`, `heading=${encodeURIComponent(`${word.pay} plan`)}`],
    '/pages/:id/ai-access/preview': ['parentId=root', `parentId=${id.folder}`, `parentId=${id.vault}`],
    '/threads': [`workspaceId=${ws}&all=1`],
    '/clip/lookup': [`workspaceId=${ws}&url=${encodeURIComponent('https://example.com/clipped')}`],
    '/workspaces/:id/member-candidates': ['q=o'],
    '/pages/:id/row-history': ['', `call=${hang.call}`],
    '/pages/:id/connections': ['', `to=${id.pay}`],
    '/later/target': [`pageId=${id.pay}`],
    '/later': ['', 'state=all'],
  }
  const names = new Map<string, string>([[ws, 'ws'], ...KEYS.map((k) => [id[k], k] as [string, string]), ...Object.entries(hang).map(([k, x]) => [x, k] as [string, string])])
  const nice = (s: string) => s.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (x) => names.get(x) ?? x)
  const ask = async (a: FastifyInstance, method: string, url: string, payload?: unknown): Promise<Answer> => {
    const r = await a.inject({ method: method as 'GET', url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) })
    const asked = `${decodeURIComponent(url)} ${payload ? JSON.stringify(payload) : ''}`
    return { what: nice(`${method} ${decodeURIComponent(url)}${payload ? ` ${JSON.stringify(payload)}` : ''}`), route: '', status: r.statusCode, text: await textOf(r as never), asked }
  }
  const done = new Set<string>()
  for (const r of apps.routes) {
    if (r.method !== 'GET' || done.has(r.url) || NOT_READ.some(([re]) => re.test(bare(r.url)))) continue
    done.add(r.url)
    const at: string[] = bare(r.url).startsWith('/admin/users/:id') ? [w.people.member.id] : r.url.includes('/workspaces/:id') || !r.url.includes(':') ? [ws] : [...some.map((k) => id[k]), hang['pay.thread'], hang['pay.file'], hang['payDeep.file'], hang['pay.suggestion'], hang.template, hang.rowTemplate, hang.boardTemplate, hang.view, hang.boardView, hang.notification, hang.webhook]
    const rest: Record<string, string> = { sid: hang.snapshot ?? ws, tid: hang.template, tag: `${word.pay}tag`, userId: w.people.owner.id, threadId: hang['pay.thread'], seq: hang.seq, pageId: id.siteInner, fileId: hang['pay.file'], blockId: 'b', deliveryId: ws, token: w.share.folder, viewId: hang.view, fieldId: 'ballot' }
    const tokens = bare(r.url).startsWith('/page-invites/') ? [hang.invite, hang.inviteOwn, hang.inviteOpen] : [rest.token]
    const urls = tokens.flatMap((token) => at.map((x) => r.url.replace(/:([A-Za-z]+)/g, (_m, name: string) => (name === 'id' ? x : ({ ...rest, token }[name] ?? x)))))
    for (const url of new Set(urls)) {
      for (const q of QUERY[bare(r.url)] ?? ['']) yield { ...(await ask(r.app, 'GET', q ? `${url}?${q}` : url)), route: `GET ${bare(r.url)}` }
    }
  }
  for (const t of [w.share.doc, w.share.folder]) {
    const refs = (await ask(apps.more, 'GET', `/api/public/${t}`)).text.match(/"ref":"[^"]+"/g) ?? []
    for (const url of [`/api/public/${t}`, `/api/public/${t}/export.md`, `/api/public/${t}/f/${hang['pay.file']}`, `/api/public/${t}/f/${hang['siteInner.file']}`]) yield { ...(await ask(apps.more, 'GET', url)), route: 'GET /public/:token' }
    for (const ref of new Set([...refs.map((x) => x.slice(7, -1)), ...KEYS.map((k) => id[k])])) yield { ...(await ask(apps.more, 'GET', `/api/public/${t}/p/${ref}`)), route: 'GET /public/:token/p/:ref' }
  }
  // what a messenger shows of a public link, and the calendar feed of the member (their own secret address)
  for (const t of [w.share.doc, w.share.folder]) yield { ...(await ask(apps.more, 'GET', `/s/${t}`)), route: 'GET /s/:token' }
  if (v === 'member') yield { ...(await ask(apps.more, 'GET', `/ical/${hang.ical}.ics`)), route: 'GET /ical/:file' }
  const posts: [FastifyInstance, string, unknown][] = [
    ...['TABLE file.name, file.mtime FROM ""', 'TASK', `LIST FROM #${word.pay}tag`, `LIST FROM [[${word.pay} later title]]`, `LIST FROM "${word.vault} title"`, 'TABLE length(rows) FROM "" GROUP BY file.folder'].map((source) => [apps.app, `/api/workspaces/${ws}/query`, { source }] as [FastifyInstance, string, unknown]),
    ...[{ type: 'collection', collectionId: id.board }, { type: 'collection', collectionId: id.staff }, { type: 'query', query: 'TABLE Link, Note FROM ""' }].flatMap((source) =>
      (source.type === 'query' ? ['Link', 'title'] : [hang.linkField, hang.noteField, 'title', 'rolled']).map((field) => [apps.app, `/api/workspaces/${ws}/charts/aggregate`, { source, groupBy: { field } }] as [FastifyInstance, string, unknown]),
    ),
    // what a revert would do, with the texts that go and come back
    ...(['home', 'plan', 'planDeep', 'pay'] as const).map((k) => [apps.app, `/api/pages/${id[k]}/revert`, { via: 'Setup', dryRun: true }] as [FastifyInstance, string, unknown]),
    [apps.app, `/api/workspaces/${ws}/revert`, { via: 'Setup', since: new Date(Date.now() - 86_400_000).toISOString(), dryRun: true }],
    [apps.more, `/api/workspaces/${ws}/sync/read`, { ids: KEYS.map((k) => id[k]) }],
  ]
  for (const [a, url, payload] of posts) yield { ...(await ask(a, 'POST', url, payload)), route: `POST ${bare(url).replace(/[0-9a-f-]{36}/, ':id')}` }
}

/** The tools of an MCP connection that read, with what they are asked. */
export function toolCalls(w: World): [string, Json][] {
  return [
    ['list_workspaces', { members: true }], ['list_pages', { format: 'lines' }], ['list_pages', { near: w.id.home }], ['search', { query: 'value' }], ['find_context', { query: 'key value plan' }],
    ['get_instructions', {}], ['catch_up', { since: '7d', peek: true }], ['changes_since', { since: new Date(Date.now() - 86_400_000).toISOString() }], ['later', { state: 'all' }], ['list_suggestions', { status: 'all' }],
    ['check_notes', { workspaceId: w.ws }], ['list_trash', {}], ['inbox', {}], ['list_templates', {}],
    ...KEYS.flatMap((k) => [['read_page', { pageId: w.id[k], backlinks: true }], ['list_comments', { pageId: w.id[k] }], ['list_versions', { pageId: w.id[k] }]] as [string, Json][]),
    ['read_pages', { ids: KEYS.filter((k) => k !== 'home').slice(0, 10).map((k) => w.id[k]) }],
    ['query_rows', { collectionId: w.id.board }], ['query_rows', { collectionId: w.id.staff }],
  ]
}

/** The text of an answer, a zip unpacked. */
async function textOf(r: { body: string; rawPayload: Buffer; headers: Record<string, unknown> }): Promise<string> {
  if (!String(r.headers['content-type']).includes('zip')) return r.body
  const zip = await (await import('jszip')).default.loadAsync(r.rawPayload)
  const parts: string[] = []
  for (const [name, f] of Object.entries(zip.files).sort(([a], [b]) => (a < b ? -1 : 1))) parts.push(name, f.dir ? '' : await f.async('string'))
  return parts.join('\n')
}

/**
 * The pages an answer tells of, without what somebody typed: the ids in the links of `home`, and of the database its chart names. The page a
 * person held a token of theirs to keeps its id there, as one that is gone for good does: without a name it says nothing.
 */
export function tellsOf(w: World, text: string, asked = ''): PageKey[] {
  const rest = text.replace(typedIn(w), '').replace(/"range":\{"kind":"subtree","page":\{"id":"[0-9a-f-]{36}","title":null,"workspaceId":null,"workspaceName":null\}\}/g, '')
  return pagesIn(w, rest, asked).filter((k) => k !== 'staff' || rest.includes(w.word.staff) || !rest.includes(w.word.home))
}
export const typedIn = (w: World) => new RegExp(`(\\]\\(|"href":"|href=\\\\?"|"url":")(https://notes\\.example\\.com)?/w/${w.ws}/p/[0-9a-f-]{36}`, 'g')

/** The pages `text` tells of, by word or by id; what the request itself named does not count. */
export function pagesIn(w: World, text: string, asked = ''): PageKey[] {
  let rest = text
  for (const x of asked.match(/zq\w+/g) ?? []) rest = rest.replaceAll(x, '')
  return KEYS.filter((k) => rest.includes(w.word[k]) || (!asked.includes(w.id[k]) && text.includes(w.id[k])))
}
