/**
 * What the same five jobs cost an agent through MCP and through inklingctl (docs/adr/2624-*). Not part of CI.
 *
 *   cd apps/server
 *   pnpm --filter @inkling/cli build
 *   DATABASE_URL=postgres://… (migrated, throwaway) node --import tsx scripts/cli-vs-mcp-bench.ts [--json]
 *
 * Runs a real /mcp on a port with seeded pages and does every job twice, for real: with tools/call, and with the
 * built CLI in a process of its own. Counted is everything that has to be in the model's context for the job:
 * what it writes (tool arguments, the command line, a heredoc) and what it reads (answers, stdout and stderr, and
 * a local file it must see before it can put the content into an argument). Estimator: context/tokens.ts on both
 * sides. Not counted on either side: the client's own wrapping of a call, and the shell tool the agent has anyway.
 * The 200 rows of the CLI side take five minutes: it keeps to the server's request limit, which this server lacks.
 *
 * Fixed cost per session:
 *   MCP full / core   server instructions + tools/list of the profile
 *   MCP deferred      server instructions + tool names; a definition only for the tools the job uses (plus the
 *                     request for them), as clients with tool search do
 *   CLI               `inklingctl guide` and its output
 */
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.PUBLIC_URL ||= 'https://notes.example.com/'
const dir = mkdtempSync(path.join(tmpdir(), 'inkling-bench-'))
process.env.DATA_DIR = path.join(dir, 'data')
mkdirSync(path.join(dir, 'data', 'uploads'), { recursive: true })

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { closeDb } = await import('../src/db/index')
  const Fastify = (await import('fastify')).default
  const { registerMcpRoutes } = await import('../src/mcp')
  const { estimateTokens } = await import('../src/context/tokens')
  const { reindexPageChunks } = await import('../src/context/chunkIndex')
  const collab = await import('../src/collab')

  const app = await h.buildTestApp()
  const front = Fastify()
  await registerMcpRoutes(front, app)
  await front.listen({ port: 0, host: '127.0.0.1' })
  const server = `http://127.0.0.1:${(front.server.address() as AddressInfo).port}`

  const user = await h.makeUser('Alice')
  const ws = (await h.makeWorkspace(user, [], 'Bench')).id
  const req = async (method: 'POST' | 'PUT', url: string, payload: object) => {
    const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: user.cookie }, payload })
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.body}`)
    return r.json()
  }
  const { secret } = await req('POST', '/agent-tokens', { name: 'Bench', expiresInDays: 7, access: 'write', range: { kind: 'all' } })

  // --- data -------------------------------------------------------------------------------------
  const heading = (text: string) => ({ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] })
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] })
  const topics = ['deploy', 'backup', 'billing', 'search', 'login', 'exports', 'metrics', 'alerts', 'mobile', 'calendar']
  const filler = (t: string, n: number) => Array.from({ length: n }, (_, i) => `The ${t} service keeps its settings in one file and reloads them on change; step ${i + 1} is checked by the person on duty.`).join(' ')
  for (const [i, t] of topics.entries()) {
    const blocks = [heading('Overview'), para(filler(t, 4)), heading('Runbook'), para(i === 0 ? `To roll back a deploy, run the rollback job with the previous build number and wait for the health check. ${filler(t, 5)}` : filler(t, 5)), heading('Decisions'), para(filler(t, 3))]
    const p = await h.makeDocPage(ws, user.id, `${t[0].toUpperCase()}${t.slice(1)} handbook`, blocks as never)
    await reindexPageChunks(p.id, blocks as never)
  }
  const database = async (title: string) => {
    const id = ((await req('POST', '/pages', { workspaceId: ws, kind: 'collection', title })) as { page: { id: string } }).page.id
    const options = ['Todo', 'Doing', 'Done'].map((name, i) => ({ id: `o${i}`, name, color: 'gray' }))
    await req('PUT', `/pages/${id}/collection/fields`, {
      fields: [{ id: 'st', name: 'Status', type: 'select', options }, { id: 'du', name: 'Due', type: 'date' }, { id: 'co', name: 'Cost', type: 'number' }, { id: 'no', name: 'Note', type: 'text' }],
    })
    return id
  }
  const dbMcp = await database('Tasks M')
  await database('Tasks C')
  const markdown = (bytes: number) => {
    let s = '# Report\n'
    for (let i = 1; s.length < bytes; i++) s += `\n## Part ${i}\n\n${filler('report', 3)}\n`
    return `${s.slice(0, bytes - 1)}\n`
  }
  const file = (name: string, body: string | Buffer) => {
    writeFileSync(path.join(dir, name), body)
    return body
  }
  const md5 = file('report.md', markdown(5 * 1024)) as string
  const md50 = file('long.md', markdown(50 * 1024)) as string
  const rows = Array.from({ length: 200 }, (_, i) => ({ Title: `Task number ${i + 1}`, Status: ['Todo', 'Doing', 'Done'][i % 3], Due: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, Cost: 100 + i, Note: `Ask team ${i % 7} first` }))
  const csv = file('tasks.csv', `Title,Status,Due,Cost,Note\n${rows.map((r) => Object.values(r).join(',')).join('\n')}\n`) as string
  // a PNG header and bytes that do not compress: only the size matters here
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from(Array.from({ length: 100 * 1024 - 16 }, (_, i) => (i * 2654435761) >>> 24))])
  file('chart.png', png)

  // --- the two sides ----------------------------------------------------------------------------
  interface Cost {
    tokens: number
    chars: number
    calls: number
  }
  const zero = (): Cost => ({ tokens: 0, chars: 0, calls: 0 })
  let cost = zero()
  let used = new Set<string>()
  const count = (s: string) => {
    cost.tokens += estimateTokens(s)
    cost.chars += s.length
  }
  const rpc = async (method: string, params: unknown, query = '') => {
    const r = await fetch(`${server}/mcp${query}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return ((await r.json()) as { result: Record<string, unknown> }).result
  }
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = (await rpc('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
    const text = r.content.map((c) => c.text).join('\n')
    if (r.isError) throw new Error(`${name}: ${text}`)
    count(name + JSON.stringify(args))
    count(text)
    cost.calls++
    used.add(name)
    return text
  }
  /** A local file read into the context, because its content has to be written into an argument. */
  const see = (s: string) => {
    count(s)
    cost.calls++
  }
  const home = path.join(dir, 'home')
  mkdirSync(home)
  const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli/dist/index.js')
  /** `line` is what the model writes, `args` the same split as the shell would; `body` its heredoc. */
  const cli = async (args: string[], body?: string) => {
    const shown = args.map((a) => (/^[\w./:-]+$/.test(a) ? a : `"${a}"`)).join(' ')
    const line = `inklingctl ${shown}${body === undefined ? '' : ` <<'EOF'\n${body}\nEOF`}`
    const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, INKLING_TOKEN: secret as string, INKLING_SERVER: server }
    const out = await new Promise<string>((resolve, reject) => {
      const p = execFile(process.execPath, [entry, ...args], { cwd: dir, env, maxBuffer: 1 << 26 }, (err, so, se) => (err ? reject(new Error(`${line.slice(0, 200)}: ${so}${se}`)) : resolve(so + se)))
      p.stdin!.end(body ?? '')
    })
    count(line)
    count(out)
    cost.calls++
    return out
  }
  const measure = async (fn: () => Promise<void>) => {
    cost = zero()
    used = new Set()
    await fn()
    return { ...cost, used: [...used] }
  }

  // --- fixed cost ---------------------------------------------------------------------------------
  const init = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench', version: '1' } })) as { instructions: string }
  const full = ((await rpc('tools/list', {})) as { tools: { name: string }[] }).tools
  const core = ((await rpc('tools/list', {}, '?profile=core')) as { tools: { name: string }[] }).tools
  const est = (s: string) => ({ tokens: estimateTokens(s), chars: s.length })
  const names = full.map((t) => `mcp__inkling__${t.name}`).join('\n')
  const fixed = {
    full: est(init.instructions + JSON.stringify(full)),
    core: est(init.instructions + JSON.stringify(core)),
    deferred: est(init.instructions + names),
    cli: est(''),
  }
  const guide = await measure(async () => void (await cli(['guide'])))
  fixed.cli = { tokens: guide.tokens, chars: guide.chars }
  /** Loading definitions on demand: the request and the definitions. */
  const load = (tools: string[]) => {
    const defs = full.filter((t) => tools.includes(t.name))
    return estimateTokens(JSON.stringify({ query: `select:${defs.map((t) => `mcp__inkling__${t.name}`).join(',')}` }) + defs.map((t) => JSON.stringify(t)).join('\n'))
  }
  const inCore = new Set(core.map((t) => t.name))
  /** The core profile: a tool it does not list is looked up with more_tools and run through it. */
  const viaMore = async (tools: string[]) => {
    let t = 0
    for (const name of tools.filter((x) => !inCore.has(x))) {
      const spec = (await rpc('tools/call', { name: 'more_tools', arguments: { tool: name } }, '?profile=core')) as { content: { text: string }[] }
      t += estimateTokens(JSON.stringify({ tool: name }) + spec.content[0].text) + estimateTokens('{"tool":"","arguments":}')
    }
    return t
  }

  // --- the jobs -------------------------------------------------------------------------------------
  const QUERY = 'roll back a deploy'
  const NEW_TEXT = `## Runbook\n\nTo roll back a deploy, run the rollback job with the previous build number, wait for the health check and tell the channel. ${filler('deploy', 2)}`
  const pageOf = (text: string) => /\(page ([0-9a-f]{8})/.exec(text)![1]
  const own = md5.replace(/^# Report\n/, '')
  const jobs: { name: string; mcp: () => Promise<void>; cli: () => Promise<void> }[] = [
    {
      name: 'Find, then read one section',
      mcp: async () => void (await tool('read_page', { pageId: pageOf(await tool('find_context', { query: QUERY })), section: 'runbook' })),
      cli: async () => void (await cli(['read', pageOf(await cli(['find', QUERY])), '--section', 'runbook'])),
    },
    {
      name: 'Change one section (read, replace)',
      mcp: async () => {
        const [{ id }] = (JSON.parse(await quiet('search', { query: 'Deploy handbook', format: 'json' })) as { results: { id: string }[] }).results
        const text = await tool('read_page', { pageId: id.slice(0, 8), section: 'runbook' })
        await tool('patch_section', { pageId: id.slice(0, 8), section: 'runbook', markdown: NEW_TEXT, mode: 'replace', baseVersion: / v=([0-9a-f]+)\)/.exec(text)![1] })
      },
      cli: async () => {
        await cli(['read', 'Backup handbook', '--section', 'runbook'])
        await cli(['edit', 'Backup handbook', '--section', 'runbook'], NEW_TEXT)
      },
    },
    { name: 'New page, 5 KB the agent writes itself', mcp: async () => void (await tool('create_page', { title: 'Own M', markdown: own })), cli: async () => void (await cli(['new', 'Own C'], own.trimEnd())) },
    ...([['5 KB', 'report.md', md5], ['50 KB', 'long.md', md50]] as const).map(([size, name, body]) => ({
      name: `New page from a ${size} file`,
      mcp: async () => {
        see(body)
        await tool('create_page', { title: `Report ${size} M`, markdown: body })
      },
      cli: async () => void (await cli(['new', `Report ${size} C`, '--file', name])),
    })),
    {
      name: 'Add 200 rows from a CSV file',
      mcp: async () => {
        see(csv)
        await tool('query_rows', { collectionId: dbMcp.slice(0, 8), describe: true })
        await tool('create_rows', { collectionId: dbMcp.slice(0, 8), rows })
      },
      cli: async () => {
        await cli(['add-rows', 'Tasks C', 'tasks.csv', '--dry-run'])
        await cli(['add-rows', 'Tasks C', 'tasks.csv'])
      },
    },
    {
      name: 'Attach a 100 KB image',
      mcp: async () => {
        const base64 = png.toString('base64')
        see(base64)
        await tool('upload_file', { pageId: (JSON.parse(await quiet('search', { query: 'Billing handbook', format: 'json' })) as { results: { id: string }[] }).results[0].id.slice(0, 8), name: 'chart.png', base64 })
      },
      cli: async () => void (await cli(['upload', 'chart.png', '--page', 'Billing handbook'])),
    },
  ]
  async function quiet(name: string, args: Record<string, unknown>) {
    const keep = { ...cost }
    const had = new Set(used)
    const r = await tool(name, args)
    cost = keep
    used = had
    return r
  }

  const out = []
  for (const j of jobs) {
    const m = await measure(j.mcp)
    const c = await measure(j.cli)
    out.push({ job: j.name, mcp: { tokens: m.tokens, chars: m.chars, calls: m.calls, more: await viaMore(m.used), load: load(m.used), tools: m.used }, cli: { tokens: c.tokens, chars: c.chars, calls: c.calls } })
  }
  const allTools = [...new Set(out.flatMap((o) => o.mcp.tools))]
  const sum = (f: (o: (typeof out)[number]) => number) => out.reduce((s, o) => s + f(o), 0)
  const session = {
    full: fixed.full.tokens + sum((o) => o.mcp.tokens),
    core: fixed.core.tokens + sum((o) => o.mcp.tokens) + (await viaMore(allTools)),
    deferred: fixed.deferred.tokens + sum((o) => o.mcp.tokens) + load(allTools),
    cli: fixed.cli.tokens + sum((o) => o.cli.tokens),
  }

  // --- time of one small call ---------------------------------------------------------------------
  const times = async (fn: () => Promise<unknown>) => {
    const t: number[] = []
    for (let i = 0; i < 21; i++) {
      const a = performance.now()
      await fn()
      t.push(performance.now() - a)
    }
    return Math.round(t.sort((x, y) => x - y)[10])
  }
  const ms = { mcp: await times(() => quiet('list_workspaces', {})), cli: await times(() => cli(['ls'])) }

  if (process.argv.includes('--json')) console.log(JSON.stringify({ fixed, out, session, ms }, null, 1))
  else {
    const n = (x: number) => x.toLocaleString('en-US')
    console.log(`tools: full ${full.length}, core ${core.length}; one small call, median of 21: MCP ${ms.mcp} ms, CLI ${ms.cli} ms\n`)
    console.log('| | MCP, all tools | MCP, core | MCP, deferred | CLI |\n|---|---|---|---|---|')
    console.log(`| Fixed per session | ${n(fixed.full.tokens)} | ${n(fixed.core.tokens)} | ${n(fixed.deferred.tokens)} | ${n(fixed.cli.tokens)} |`)
    for (const o of out) console.log(`| ${o.job} (calls: ${o.mcp.calls} / ${o.cli.calls}) | ${n(o.mcp.tokens)} | ${n(o.mcp.tokens + o.mcp.more)} | ${n(o.mcp.tokens + o.mcp.load)} | ${n(o.cli.tokens)} |`)
    console.log(`| All of it in one session | ${n(session.full)} | ${n(session.core)} | ${n(session.deferred)} | ${n(session.cli)} |`)
    console.log('\ncharacters (jobs only, MCP / CLI):')
    for (const o of out) console.log(`  ${o.job}: ${n(o.mcp.chars)} / ${n(o.cli.chars)}`)
  }

  await front.close()
  await collab.destroyCollab()
  await app.close()
  await closeDb()
  rmSync(dir, { recursive: true, force: true })
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err)
    process.exit(1)
  },
)
