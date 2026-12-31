/**
 * GET /pages/:id/collection?since=… (docs/adr/3118-*) and GET /workspaces/:id/pages?since=… (docs/adr/3155-*): the rows, or
 * pages, are read and made for the viewer as always; of the finished answer only what the screen does not have yet is sent.
 * The comparison is with the bytes of each row as it was sent, so
 * everything a row says (values, links, formulas, votes, open questions, who is at work on it, whether the viewer may see it at all)
 * counts, and nothing has to be told here when a row says something new.
 *
 * What was sent is remembered as a digest per row, in memory. Whoever asks with something that is not remembered gets everything.
 */
import { createHash } from 'node:crypto'
import type { CollectionBody, CollectionDelta, CollectionFull, ListDelta, PageListAnswer, PageMetaDTO, RootSortDTO } from '@inkling/shared'

/** What one answer had: the ids one after another, and as many digests. */
interface Sent {
  ids: string
  digests: Buffer
}
interface Known {
  rows: Sent
  refs: Sent
}
const ID = 36
const DIGEST = 12
const sizeOf = (s: Sent) => (s.ids.length / ID) * (ID + DIGEST) + 200
/** What an entry takes besides: its key and its place in the map. */
const ENTRY = 300

/** What was sent, up to `limit` bytes for all together. The one not sent for longest goes first. */
function memory<K>(limit: number, size: (k: K) => number) {
  const all = new Map<string, K>()
  let bytes = 0
  const drop = (key: string) => {
    const old = all.get(key)
    if (old === undefined) return
    all.delete(key)
    bytes -= size(old) + key.length + ENTRY
  }
  return {
    get: (key: string) => all.get(key),
    put(key: string, k: K): void {
      drop(key)
      all.set(key, k)
      bytes += size(k) + key.length + ENTRY
      for (const first of all.keys()) {
        if (bytes <= limit) break
        drop(first)
      }
    },
    /** As after a restart (tests). */
    clear: () => [...all.keys()].forEach(drop),
  }
}
/** About 40 viewers of 10,000 rows with a link each. */
const databases = memory<Known>(32 * 1024 * 1024, (k) => sizeOf(k.rows) + sizeOf(k.refs))
/** The last 170 answers of 2,000 pages: while somebody types each viewer gets one every 20 s. Apart, so that neither pushes the other out. */
export const pageLists = memory<Sent>(16 * 1024 * 1024, sizeOf)

export const deltaStats = { whole: 0, delta: 0 }

function digest(list: [id: string, value: unknown][]): Sent {
  // memory of its own: a piece of Node's shared pool would keep the whole pool for as long as this is remembered
  const digests = Buffer.allocUnsafeSlow(list.length * DIGEST)
  for (const [i, [, value]] of list.entries()) createHash('sha1').update(JSON.stringify(value)).digest().copy(digests, i * DIGEST, 0, DIGEST)
  return { ids: list.map(([id]) => id).join(''), digests }
}

/** Where `now` differs from `was`: places in `now` that are new or changed, ids that are gone, and whether the rest kept its order. */
function compare(was: Sent, now: Sent): { changed: number[]; added: Set<number>; gone: string[]; sameOrder: boolean } {
  const left = new Map<string, number>()
  for (let i = 0; i * ID < was.ids.length; i++) left.set(was.ids.slice(i * ID, (i + 1) * ID), i)
  const changed: number[] = []
  const added = new Set<number>()
  let sameOrder = true
  let last = -1
  for (let i = 0; i * ID < now.ids.length; i++) {
    const id = now.ids.slice(i * ID, (i + 1) * ID)
    const at = left.get(id)
    if (at === undefined) {
      changed.push(i)
      added.add(i)
      continue
    }
    left.delete(id)
    if (at < last) sameOrder = false
    last = at
    if (was.digests.compare(now.digests, i * DIGEST, (i + 1) * DIGEST, at * DIGEST, (at + 1) * DIGEST) !== 0) changed.push(i)
  }
  return { changed, added, gone: [...left.keys()], sameOrder }
}

type Compared = ReturnType<typeof compare>
/** More than half of it: the whole is as good, and simpler. */
const few = (r: Compared, of: number) => 2 * r.changed.length <= of
const listDelta = <T extends { id: string }>(base: string, rows: T[], r: Compared): ListDelta<T> => ({
  base,
  count: rows.length,
  rows: r.changed.map((i) => rows[i]),
  at: Object.fromEntries([...r.added].map((i) => [rows[i].id, i])),
  gone: r.gone,
  ...(r.sameOrder ? {} : { order: rows.map((x) => x.id) }),
})

/** The list of pages, finished as `viewer` (as below) sees it. */
export function pagesSince(viewer: string, since: string, body: { pages: PageMetaDTO[]; rootSort?: RootSortDTO }): PageListAnswer {
  const { pages, ...rest } = body
  const now = digest(pages.map((p) => [p.id, p]))
  const rev = createHash('sha1').update(now.ids).update(now.digests).digest('base64url')
  const was = pageLists.get(`${viewer}|${since}`)
  pageLists.put(`${viewer}|${rev}`, now)
  const r = was && compare(was, now)
  return r && few(r, pages.length) ? { ...rest, rev, delta: listDelta(since, pages, r) } : { ...body, rev }
}

/** `viewer`: everything besides the content that an answer may depend on; what one viewer got is never compared with for another. */
export function sinceAnswer(viewer: string, since: string, body: CollectionBody): CollectionFull | CollectionDelta {
  const { rows, refs = {}, ...rest } = body
  const refList = Object.entries(refs)
  const now: Known = { rows: digest(rows.map((r) => [r.id, r])), refs: digest(refList) }
  const rev = createHash('sha1').update(now.rows.ids).update(now.rows.digests).update('|').update(now.refs.ids).update(now.refs.digests).digest('base64url')
  const was = databases.get(`${viewer}|${since}`)
  databases.put(`${viewer}|${rev}`, now)
  if (was) {
    const r = compare(was.rows, now.rows)
    const f = compare(was.refs, now.refs)
    if (few(r, rows.length) && few(f, Math.max(refList.length, 100))) {
      deltaStats.delta++
      return { ...rest, rev, delta: { ...listDelta(since, rows, r), refs: Object.fromEntries(f.changed.map((i) => refList[i])), refsGone: f.gone } }
    }
  }
  deltaStats.whole++
  return { ...body, refs, rev }
}
