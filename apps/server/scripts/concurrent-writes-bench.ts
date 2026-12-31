/**
 * Many writers in one database at once (docs/adr/2824-*, docs/PERFORMANCE.md): two loops for each way of writing, at the same
 * 14 rows, for SEC seconds. Prints how long each way took, how many deadlocks Postgres broke up and every answer from 300 up.
 *   cd apps/server && DATABASE_URL=postgres://…/throwaway node --import tsx scripts/concurrent-writes-bench.ts [seconds] [ways]
 * ways: paste,person,cell,rename,create,link,self,move,trash,undo (comma separated; default all but undo, which needs the row history)
 * In process, so numbers are for comparing two versions on one machine, in turns.
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-writes-${process.pid}`
const h = await import('../src/mcpTools/testHarness')
const { db } = await import('../src/db/index')
const { sql } = await import('drizzle-orm')

const SEC = Number(process.argv[2] ?? 20)
const DEFAULT = ['paste', 'person', 'cell', 'rename', 'create', 'link', 'self', 'move', 'trash']
const names = process.argv[3]?.split(',') ?? DEFAULT

const errors: Record<string, number> = {}
const count = (o: Record<string, number>, k: string) => (o[k] = (o[k] ?? 0) + 1)
console.error = (...a: unknown[]) => {
  const e = a.map((x) => (x as { cause?: Error })?.cause?.message ?? (x as Error)?.message ?? String(x)).join(' ')
  count(errors, e.replace(/[0-9a-f-]{36}/g, '#').replace(/\s+/g, ' ').slice(0, 110))
}

const app = await h.buildTestApp()
const people = [await h.makeUser('Ada'), await h.makeUser('Bob'), await h.makeUser('Eve')]
const ws = await h.makeWorkspace(people[0], people.slice(1))
type Person = (typeof people)[number]
const as = (u: Person, method: string, url: string, payload?: object) =>
  app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
const setUp = async (method: string, url: string, payload: object) => {
  const r = await as(people[0], method, url, payload)
  if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
  return r.json()
}
const database = async (title: string) => (await setUp('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title })).page.id as string
const addRows = async (c: string, n: number) =>
  (await setUp('POST', `/pages/${c}/collection/rows/batch`, { rows: Array.from({ length: n }, (_, i) => ({ title: `r${i}`, props: {} })) })).rows.map((r: { id: string }) => r.id) as string[]

const [c, linkedTo, elsewhere] = [await database('Tasks'), await database('Links'), await database('Elsewhere')]
const relation = (id: string, targetPageId: string) => ({ id, name: id, type: 'relation', relation: { targetPageId, twoWay: true } })
await setUp('PUT', `/pages/${c}/collection/fields`, {
  fields: [...Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: 'text' })), { id: 'who', name: 'Who', type: 'person' }, relation('rel', linkedTo), relation('self', c)],
})
const rows = await addRows(c, 14)
const links = await addRows(linkedTo, 8)

const R = (n: number) => Math.floor(Math.random() * n)
const any = <T>(l: T[]): T => l[R(l.length)]
const some = (l: string[], n: number) => [...new Set(Array.from({ length: n }, () => any(l)))]
const cell = () => ({ [`f${R(5)}`]: `v${R(99)}` })
const ways: Record<string, () => ReturnType<typeof as>> = {
  paste: () => as(any(people), 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: some(rows, 10).map((id) => ({ id, props: cell(), ...(R(4) ? {} : { title: `t${R(99)}` }) })) }),
  person: () => as(any(people), 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: some(rows, 6).map((id) => ({ id, props: { who: any(people).id } })) }),
  cell: () => as(any(people), 'PATCH', `/pages/${any(rows)}/props`, { props: cell() }),
  rename: () => as(any(people), 'PATCH', `/pages/${any(rows)}`, { title: `n${R(99)}` }),
  create: () => as(any(people), 'POST', `/pages/${c}/collection/rows/batch`, { rows: Array.from({ length: 5 }, () => ({ title: 'x', props: cell() })) }),
  link: () => as(any(people), 'PATCH', `/pages/${any(rows)}/props`, { props: { rel: some(links, 3) } }),
  self: () => as(any(people), 'PATCH', `/pages/${any(rows)}/props`, { props: { self: some(rows, 4) } }),
  move: async () => {
    const id = any(rows)
    const r = await as(people[0], 'PATCH', `/pages/${id}`, { parentId: elsewhere })
    const back = await as(people[0], 'PATCH', `/pages/${id}`, { parentId: c })
    return r.statusCode >= 300 ? r : back
  },
  trash: async () => {
    const id = any(rows)
    const r = await as(people[0], 'DELETE', `/pages/${id}`)
    const back = await as(people[0], 'POST', `/pages/${id}/restore`)
    return r.statusCode >= 300 ? r : back
  },
  undo: async () => {
    const list = await as(people[0], 'GET', `/pages/${c}/row-history?limit=10`)
    const calls = (list.json().calls ?? []) as { call: string }[]
    return calls.length ? as(people[0], 'POST', `/pages/${c}/row-history/undo`, { call: any(calls).call }) : list
  },
}

const deadlocks = async () => {
  await db.execute(sql`SELECT pg_stat_clear_snapshot()`)
  return Number(((await db.execute(sql`SELECT deadlocks AS n FROM pg_stat_database WHERE datname = current_database()`)) as unknown as { n: string }[])[0].n)
}
const took: Record<string, number[]> = {}
const answers: Record<string, number> = {}
const before = await deadlocks()
const end = Date.now() + SEC * 1000
await Promise.all(
  [...names, ...names].map(async (name) => {
    while (Date.now() < end) {
      const t = performance.now()
      const r = await ways[name]()
      ;(took[name] ??= []).push(performance.now() - t)
      if (r.statusCode >= 300) count(answers, `${name} ${r.statusCode} ${/"code":"(\w+)/.exec(r.body)?.[1] ?? ''}`)
      await new Promise((ok) => setTimeout(ok, R(40)))
    }
  }),
)
await new Promise((ok) => setTimeout(ok, 1500)) // Postgres reports its counters once a second
const at = (l: number[], q: number) => Math.round(l[Math.min(l.length - 1, Math.floor(l.length * q))])
for (const name of names) {
  const l = took[name].sort((x, y) => x - y)
  console.log(name.padEnd(8), JSON.stringify({ n: l.length, p50: at(l, 0.5), p95: at(l, 0.95), max: at(l, 1) }))
}
console.log('writes', Object.values(took).reduce((n, l) => n + l.length, 0), 'deadlocks', (await deadlocks()) - before, 'answers', JSON.stringify(answers), 'console', JSON.stringify(errors))
process.exit(0)
