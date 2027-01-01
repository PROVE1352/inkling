import type { PageMetaDTO } from '@inkling/shared'

/** The pages edited last, newest first: ⌘O and ⌘K before anything is typed, and the workspace home. */
export function recentPages(pages: readonly PageMetaDTO[] | undefined, max: number, skipFolders = false): PageMetaDTO[] {
  return (pages ?? [])
    .filter((p) => !p.deletedAt && !(skipFolders && p.kind === 'folder'))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, max)
}

/** A line of the workspace home: one page, or a database with the rows of it that were edited one after the other. */
export interface RecentEntry {
  /** As the server counts (HomeRecentDTO): the database of a row, else the page. */
  key: string
  /** The newest of them: when, and who edited last. */
  head: PageMetaDTO
  page: PageMetaDTO
  /** Newest first; empty for a page on its own. */
  rows: PageMetaDTO[]
}

/**
 * The pages edited last, without folders. Seven rows added to a database are one thing that was done: rows of one database that follow each other are one
 * line, also with the database itself, and a database has one such line: its latest. A single row stays a page, and so does one whose database is not in
 * the list (a guest who was given the row alone).
 */
export function recentEntries(pages: readonly PageMetaDTO[] | undefined, max: number): RecentEntry[] {
  const list = (pages ?? [])
    .filter((p) => !p.deletedAt && p.kind !== 'folder')
    // rows that came in one call have one time: in the order of the database, as the server has it
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : 1))
  const databases = new Map(list.filter((p) => p.kind === 'collection').map((p) => [p.id, p]))
  const keyOf = (p: PageMetaDTO) => (p.parentId && databases.has(p.parentId) ? p.parentId : p.id)
  const out: RecentEntry[] = []
  const shown = new Set<string>()
  for (let i = 0; i < list.length && out.length < max; ) {
    const key = keyOf(list[i])
    const from = i
    while (i < list.length && keyOf(list[i]) === key) i++
    const of = list.slice(from, i)
    const page = (of.length > 1 && databases.get(key)) || of[0]
    if (shown.has(page.id)) continue
    shown.add(page.id)
    out.push({ key, head: of[0], page, rows: page.kind === 'collection' ? of.filter((p) => p !== page) : [] })
  }
  return out
}
