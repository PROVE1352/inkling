import type { PageMetaDTO } from '@inkling/shared'

/** The pages edited last, newest first: ⌘O and ⌘K before anything is typed, and the workspace home. */
export function recentPages(pages: readonly PageMetaDTO[] | undefined, max: number, skipFolders = false): PageMetaDTO[] {
  return (pages ?? [])
    .filter((p) => !p.deletedAt && !(skipFolders && p.kind === 'folder'))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, max)
}
