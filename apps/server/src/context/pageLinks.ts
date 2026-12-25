import { extractPageLinkTexts, resolveWikiLink, wikiLinkTexts } from '../md/convert'
import type { AnyBlock, ResolveTitle } from '../md/convert'

/**
 * The links a page already has, for a write that sends them back (docs/adr/2741-*). A read shows a
 * page link as `[[its text]]`; when that text is not a title (an alias, a page the title resolver
 * cannot tell apart) an edit of its paragraph turned the link into plain text. Such a text now finds
 * the link this page has under it. A real title always wins, and a text two links share finds none.
 *
 * `blocks` is read only when the Markdown has a wiki link nothing else resolves.
 */
export async function withPageLinks(resolveTitle: ResolveTitle, markdown: string, blocks: () => Promise<AnyBlock[]>): Promise<ResolveTitle> {
  if (!wikiLinkTexts(markdown).some((inner) => !resolveWikiLink(inner, resolveTitle))) return resolveTitle
  const have = extractPageLinkTexts(await blocks())
  if (!have.size) return resolveTitle
  return (title) => resolveTitle(title) ?? have.get(title) ?? null
}
