// The list of pages is asked for whenever one of them changed, so all day while somebody writes: only what changed since
// the last answer comes over the line (docs/adr/3155-*). What is on the screen may be ahead of the server (a page just moved, one made
// without a connection), so the changes are put into the last answer itself, which is kept next to the query and goes with it.
import { applyListDelta, type PageListAnswer, type PageMetaDTO } from '@inkling/shared'
import { replaceEqualDeep, type QueryClient } from '@tanstack/react-query'

/** By the query itself: when the cache lets go of it, so does this. */
const lastAnswer = new WeakMap<object, { rev: string; pages: PageMetaDTO[] }>()

/** The pages as the server has them now. `ask(since)` makes the request and gives the parsed answer. */
export async function readPageList(qc: QueryClient, key: readonly unknown[], ask: (since: string) => Promise<PageListAnswer>): Promise<PageMetaDTO[]> {
  const query = qc.getQueryCache().find({ queryKey: key, exact: true })
  const last = query && lastAnswer.get(query)
  let a = await ask(last?.rev ?? '0')
  let pages = 'delta' in a ? last && applyListDelta(last.pages, last.rev, a.delta) : a.pages
  if (!pages) {
    a = await ask('0')
    if (!('pages' in a)) throw new Error('The whole list of pages was asked for')
    pages = a.pages
  }
  // the pages that did not change are the objects there are already
  if (last && 'pages' in a) pages = replaceEqualDeep(last.pages, pages)
  // a server that does not know `since` sends no rev
  if (query && a.rev) lastAnswer.set(query, { rev: a.rev, pages })
  else if (query) lastAnswer.delete(query)
  return pages
}
