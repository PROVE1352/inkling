import path from 'node:path'
import { sql } from 'drizzle-orm'
import type { ServerUsageDTO } from '@inkling/shared'
import { db } from '../db/index'
import { env } from '../env'
import { folderDiskBytes } from '../quota/instance'
import { countWorkspaceStorage } from '../quota/storage'

/** How much is used now, shown beside the limits. Walks the upload folder and adds up tables: at most every five minutes. */
const TTL_MS = 5 * 60_000

let last: { at: number; usage: ServerUsageDTO } | null = null
let running: Promise<ServerUsageDTO> | null = null

const rows = async <T>(q: ReturnType<typeof sql>): Promise<T[]> => (await db.execute(q)) as unknown as T[]
const safe = <T>(f: () => Promise<T>): Promise<T | null> =>
  f().catch((err: unknown) => {
    console.warn('[inkling] server usage: a count failed', err)
    return null
  })
type Top = { name: string; count: number }

async function count(): Promise<ServerUsageDTO> {
  const [one, disk, topStorage, topPages, topMembers, trash] = await Promise.all([
    safe(async () => {
      const [r] = await rows<{ users: number; workspaces: number; gone: number; company: number; big: string | null; db: string }>(sql`
        SELECT (SELECT count(*)::int FROM users WHERE NOT trial) AS users,
               (SELECT count(*)::int FROM workspaces) AS workspaces,
               (SELECT count(*)::int FROM workspaces WHERE deleted_at IS NOT NULL) AS gone,
               (SELECT count(*)::int FROM users WHERE origin = 'oidc') AS company,
               (SELECT max(size)::bigint FROM files) AS big,
               pg_database_size(current_database())::bigint AS db`)
      return r
    }),
    safe(() => folderDiskBytes(path.resolve(env.dataDir))),
    safe(async () => {
      // the exact count (what the limit goes by) only of the three that hold most in files and bodies
      const top = await rows<{ id: string; name: string }>(sql`
        SELECT w.id, w.name FROM workspaces w
          LEFT JOIN (SELECT workspace_id AS ws, sum(size) AS n FROM files GROUP BY 1) f ON f.ws = w.id
          LEFT JOIN (SELECT p.workspace_id AS ws, sum(octet_length(d.state)) AS n FROM page_docs d JOIN pages p ON p.id = d.page_id GROUP BY 1) b ON b.ws = w.id
         WHERE w.deleted_at IS NULL ORDER BY coalesce(f.n, 0) + coalesce(b.n, 0) DESC LIMIT 3`)
      let most: { name: string; bytes: number } | null = null
      for (const w of top) {
        const { total } = await countWorkspaceStorage(db, w.id)
        if (!most || total > most.bytes) most = { name: w.name, bytes: total }
      }
      return most
    }),
    safe(async () => (await rows<Top>(sql`
      SELECT w.name, count(*)::int AS count FROM pages p JOIN workspaces w ON w.id = p.workspace_id
       WHERE w.deleted_at IS NULL GROUP BY w.id ORDER BY 2 DESC LIMIT 1`))[0] ?? null),
    safe(async () => (await rows<Top>(sql`
      SELECT w.name, count(*)::int AS count FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE w.deleted_at IS NULL GROUP BY w.id ORDER BY 2 DESC LIMIT 1`))[0] ?? null),
    safe(async () => {
      const [r] = await rows<{ pages: number; bytes: string }>(sql`
        WITH t AS (SELECT id FROM pages WHERE deleted_at IS NOT NULL)
        SELECT (SELECT count(*)::int FROM t) AS pages,
               ((SELECT coalesce(sum(size), 0) FROM files WHERE page_id IN (SELECT id FROM t))
              + (SELECT coalesce(sum(octet_length(state)), 0) FROM page_docs WHERE page_id IN (SELECT id FROM t)))::bigint AS bytes`)
      return { pages: Number(r.pages), bytes: Number(r.bytes) }
    }),
  ])
  return {
    users: one?.users ?? null,
    storageBytes: one && disk !== null ? Number(one.db) + disk : null,
    biggestFileBytes: one ? Number(one.big ?? 0) : null,
    workspaces: one?.workspaces ?? null,
    topStorage,
    topPages,
    topMembers,
    trash,
    deletedWorkspaces: one?.gone ?? null,
    companyOnly: one?.company ?? null,
  }
}

export async function serverUsage(): Promise<ServerUsageDTO> {
  if (last && Date.now() - last.at < TTL_MS) return last.usage
  running ??= count()
    .then((usage) => (last = { at: Date.now(), usage }).usage)
    .finally(() => {
      running = null
    })
  return running
}

/** Test hook. */
export function _resetServerUsage(): void {
  last = null
}
