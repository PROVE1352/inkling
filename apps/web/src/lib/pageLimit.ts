import type { PageMetaDTO } from '@inkling/shared'

// Pages only some roles see (docs/adr/3012-*), worked out from the page list the sidebar has. The server decides
// who sees what; this only words it.

type P = Pick<PageMetaDTO, 'id' | 'parentId' | 'title' | 'kind' | 'limited' | 'limitedTo'>

/** The nearest page with a limit of its own, from `id` up: the page itself or one above it. */
export function limitSource(pages: readonly P[] | undefined, id: string | null | undefined): P | null {
  const by = new Map((pages ?? []).map((p) => [p.id, p]))
  for (let at = id ? by.get(id) : undefined, n = 0; at && n < 100; at = at.parentId ? by.get(at.parentId) : undefined, n++) {
    if (at.limitedTo) return at
  }
  return null
}

/**
 * A database or folder that is open, with something limited right in it: people who see less get other counts and sums.
 * Said only to those who see what is limited. The others are not told that there is more.
 */
export function holdsLimited(pages: readonly P[] | undefined, page: P | undefined): boolean {
  if (!page || page.limited || (page.kind !== 'collection' && page.kind !== 'folder')) return false
  return (pages ?? []).some((p) => p.parentId === page.id && !!p.limitedTo)
}

/** Would the move put a page that everyone sees under a limit? Then the page whose limit it is. */
export function comesUnderLimit(pages: readonly P[] | undefined, moving: readonly string[], parentId: string | null): P | null {
  const source = limitSource(pages, parentId)
  if (!source) return null
  return moving.some((id) => !(pages ?? []).find((p) => p.id === id)?.limited) ? source : null
}
