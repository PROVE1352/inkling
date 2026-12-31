/**
 * Writing a "Files & photos" cell (docs/adr/2952-*). A cell names files, it does not open them: GET /files/:id asks about
 * the page the file belongs to (`files.page_id`), whatever a cell says. What is checked here is that nobody puts a file in
 * a cell that they cannot see: its name would be told to everyone who sees the row.
 */
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { fileIdOf, fileItem, fileItems, FILES_MAX } from '@inkling/shared'
import type { CollectionField, FileItem, WorkspaceAccessRole } from '@inkling/shared'
import { db } from './db/index'
import { files, pages } from './db/schema'
import { AppError, badRequest } from './errors'
import { visibleTo } from './pageDto'
import { currentRange } from './tokenRange'

type Exec = Pick<typeof db, 'select'>
type Props = Record<string, unknown>

export interface FilesWrite {
  field: Pick<CollectionField, 'name'>
  value: unknown
  /** the row's stored cells: a file that is in one of them may stay, also for somebody who cannot see it */
  had: Props | null | undefined
}

/** Guests see files, they put none in and take none out (as people cells, docs/adr/2146-*). */
export function assertMayWriteFiles(role: WorkspaceAccessRole | null, fields: CollectionField[], props: Props): void {
  if (role === 'guest' && fields.some((f) => f.type === 'files' && f.id in props)) {
    throw new AppError(403, 'GUEST_FILES', 'Guests cannot change files in a database')
  }
}

/**
 * The files to store for each of these cells, in the order given, named by the server's own record of them. A file has to
 * be in this workspace and on a page the writer sees; a missing, foreign or hidden one gets the same answer.
 */
export async function checkFilesWrites(exec: Exec, who: { workspaceId: string; userId: string; role: WorkspaceAccessRole }, writes: FilesWrite[]): Promise<FileItem[][]> {
  const asked = writes.map(({ field, value, had }) => {
    if (!Array.isArray(value)) throw badRequest(`"${field.name}" holds files: a list of files uploaded to this workspace`)
    const ids = value.map((v) => {
      const id = fileIdOf(v)
      if (!id) throw badRequest(`"${field.name}": only files uploaded to this workspace, by id or /files/<id>`)
      return id
    })
    const list = [...new Set(ids)]
    if (list.length > FILES_MAX) throw new AppError(400, 'FILES_LIMIT', `"${field.name}" holds at most ${FILES_MAX} files`)
    const stays = new Map(Object.values(had ?? {}).flatMap((v) => fileItems(v).map((f) => [fileIdOf(f.url)!, f] as const)))
    return { field, list, stays }
  })
  const wanted = [...new Set(asked.flatMap((a) => a.list.filter((id) => !a.stays.has(id))))]
  const seen = new Map<string, FileItem>()
  // a file without a page belongs to the whole workspace: not to a guest or a connection limited to a subtree (GET /files/:id)
  const whole = who.role !== 'guest' && currentRange(who.userId)?.kind !== 'subtree'
  for (let i = 0; i < wanted.length; i += 1000) {
    const rows = await exec
      .select({ id: files.id, name: files.name, mime: files.mime })
      .from(files)
      .leftJoin(pages, eq(pages.id, files.pageId))
      .where(
        and(
          inArray(files.id, wanted.slice(i, i + 1000)),
          eq(files.workspaceId, who.workspaceId),
          or(and(eq(pages.id, files.pageId), eq(pages.workspaceId, who.workspaceId), isNull(pages.deletedAt), visibleTo(who.userId)), whole ? isNull(files.pageId) : undefined),
        ),
      )
    for (const f of rows) seen.set(f.id, fileItem(f))
  }
  return asked.map(({ field, list, stays }) =>
    list.map((id) => {
      const f = stays.get(id) ?? seen.get(id)
      if (!f) throw new AppError(400, 'FILE_NOT_FOUND', `"${field.name}": a file is not in this workspace, or not visible to you`)
      return f
    }),
  )
}

/** What is left of an old value: its files that still are in the workspace (docs/adr/2952-*). */
export async function filesLeft(exec: Exec, workspaceId: string, old: unknown): Promise<FileItem[]> {
  const items = fileItems(old)
  if (!items.length) return []
  const rows = await exec.select({ id: files.id }).from(files).where(and(inArray(files.id, items.map((f) => fileIdOf(f.url)!)), eq(files.workspaceId, workspaceId)))
  const here = new Set(rows.map((r) => r.id))
  return items.filter((f) => here.has(fileIdOf(f.url)!))
}

/** The cells of a copy (a structure template, docs/adr/0920-*) without files that are not of this workspace. In place. */
export async function keepOwnFiles(exec: Exec, workspaceId: string, rows: { props: Props; fields: CollectionField[] }[]): Promise<void> {
  const cells = rows.flatMap((r) => r.fields.filter((f) => f.type === 'files' && f.id in r.props).map((f) => ({ props: r.props, id: f.id, items: fileItems(r.props[f.id]) })))
  const ids = [...new Set(cells.flatMap((c) => c.items.map((f) => fileIdOf(f.url)!)))]
  const own = new Set<string>()
  for (let i = 0; i < ids.length; i += 1000) {
    const found = await exec.select({ id: files.id }).from(files).where(and(inArray(files.id, ids.slice(i, i + 1000)), eq(files.workspaceId, workspaceId)))
    for (const f of found) own.add(f.id)
  }
  for (const c of cells) {
    const kept = c.items.filter((f) => own.has(fileIdOf(f.url)!))
    if (kept.length) c.props[c.id] = kept
    else delete c.props[c.id]
  }
}
