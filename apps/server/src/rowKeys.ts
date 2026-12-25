import { createHash } from 'node:crypto'
import { and, between, eq, inArray, isNull } from 'drizzle-orm'
import type { CollectionField, RowDTO } from '@inkling/shared'
import { autoSourceColumns, fillAuto } from './collectionQuery/autoValues'
import { rowVersionSql } from './collectionQuery/compile'
import { db } from './db/index'
import { collections, pages } from './db/schema'
import { pageColumns, toRowDTO, visibleTo } from './pageDto'

/**
 * Repeat protection for adding several rows (docs/adr/2643-*), without a table: the ids of the rows
 * are made from the key. The first 60 bits come from person, collection, key and position, the last
 * 32 from what was sent. The same call again finds its first row by primary key; the same key with
 * other rows finds an id that differs only at the end, and is refused. It holds as long as the rows
 * exist (the trash included), over restarts and reconnects, and two calls at once are ordered by the
 * workspace's tree lock.
 */
export function keyRowIds(a: { userId: string; collectionId: string; key: string; content: unknown; count: number }): string[] {
  const content = createHash('sha256').update(JSON.stringify(a.content)).digest('hex').slice(0, 8)
  return Array.from({ length: a.count }, (_, i) => {
    const h = createHash('sha256').update(`${a.userId}\n${a.collectionId}\n${a.key}\n${i}`).digest('hex')
    // a valid version 4 / variant 1 id, like the ones the database makes
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(12, 15)}-a${h.slice(15, 18)}-${h.slice(18, 22)}${content}`
  })
}

/** The first row a key made, whatever was sent with it (trashed or moved ones too). */
export async function findKeyRow(exec: Pick<typeof db, 'select'>, firstId: string): Promise<{ id: string; createdAt: Date } | null> {
  const head = firstId.slice(0, 18)
  const [row] = await exec
    .select({ id: pages.id, createdAt: pages.createdAt })
    .from(pages)
    .where(between(pages.id, `${head}-0000-000000000000`, `${head}-ffff-ffffffffffff`))
    .limit(1)
  return row ?? null
}

/** Live rows of the collection the person can see, in the order of `ids`, with their versions. */
export async function rowsById(collectionId: string, userId: string, ids: string[]): Promise<(RowDTO & { version: string })[]> {
  const [c] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, collectionId)).limit(1)
  const fields = (c?.fields ?? []) as CollectionField[]
  const rows = await db
    .select({ ...pageColumns, props: pages.props, version: rowVersionSql(), ...autoSourceColumns })
    .from(pages)
    .where(and(inArray(pages.id, ids), eq(pages.parentId, collectionId), isNull(pages.deletedAt), visibleTo(userId)))
  const at = new Map(ids.map((id, i) => [id, i]))
  rows.sort((x, y) => at.get(x.id)! - at.get(y.id)!)
  const dtos = rows.map((row) => ({ ...toRowDTO(row, { ...((row.props ?? {}) as Record<string, unknown>) }), version: row.version as string }))
  await fillAuto(fields, dtos, rows, { in: collectionId })
  return dtos
}
