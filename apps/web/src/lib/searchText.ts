import type { PageMetaDTO } from '@inkling/shared'

// What a search result says about itself: where the words are, and where the page is.

/** The words of a query, longest first, after the query itself: the whole phrase is marked where it stands as one. */
export function searchTerms(query: string): string[] {
  const q = query.trim()
  if (!q) return []
  const words = q.split(/\s+/).sort((a, b) => b.length - a.length)
  return words.length > 1 ? [q, ...words] : [q]
}

/** `text` from a little before the first match, so that one line of it shows the match. */
export function fromMatch(text: string, query: string, lead = 14): string {
  const low = text.toLowerCase()
  const at = searchTerms(query)
    .map((w) => low.indexOf(w.toLowerCase()))
    .find((i) => i >= 0)
  if (at === undefined || at <= lead) return text
  const cut = text.indexOf(' ', at - lead)
  return `…${text.slice(cut >= 0 && cut < at ? cut + 1 : at - lead)}`
}

/** The titles over a page, from the top: "Reading › 2026", of a long way its two ends: "Reading › … › May". Empty at the top level. */
export function pagePath(byId: ReadonlyMap<string, PageMetaDTO>, parentId: string | null, untitled: string): string {
  const names: string[] = []
  const seen = new Set<string>()
  let cur = parentId ? byId.get(parentId) : undefined
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    names.unshift(cur.title || untitled)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return (names.length > 2 ? [names[0], '…', names[names.length - 1]] : names).join(' › ')
}
