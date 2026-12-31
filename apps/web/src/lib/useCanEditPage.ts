import { useMemo } from 'react'
import { usePageLock, usePages } from '../api'
import { lockRootOf } from './editLock'
import { useIsGuest } from './useGuest'

/**
 * Whether this person may edit a page that is not the one on screen (a database inside it, a row beside
 * it). The rule of PageView: a guest, or anyone under a lock, may not until the server says so. For other
 * members the page list already answers; `ask` asks the server too, for a level given on that page alone
 * (docs/adr/1251-*). The server decides every write either way.
 */
export function useCanEditPage(wsId: string, pageId: string, ask: boolean): { edit: boolean; comment: boolean } {
  const guest = useIsGuest(wsId)
  const pages = usePages(wsId)
  const [locked, scope] = useMemo(
    () => [!!lockRootOf(pages.data, pageId), pages.data?.find((p) => p.id === pageId)?.scope],
    [pages.data, pageId],
  )
  const must = guest || locked
  const lock = usePageLock(pageId, must || (ask && scope !== 'private'))
  // commenting (and so voting, docs/adr/2901-*) is offered until the answer says otherwise, as on the page itself
  return { edit: lock.data ? lock.data.canEdit : !must, comment: lock.data?.canComment !== false }
}
