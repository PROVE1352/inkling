// "New database" from anywhere (sidebar, ⌘K, a page's menu, the slash menu) opens one start screen
// (docs/adr/2671-*). Nothing is created until its button is pressed, so what was asked for travels here: the place,
// and what to do with the new page. Same shape as confirm.ts; drawn by components/newDatabase/, mounted once in
// AppLayout.
import type { PageMetaDTO, PageScope } from '@inkling/shared'

export interface NewDatabaseRequest {
  wsId: string
  /** The page it goes under (its section comes with it); absent = the top level of `scope`. */
  parentId?: string
  scope?: PageScope
  /** Instead of opening the new database, e.g. show it in the document the slash menu was used in. */
  onCreated?: (page: PageMetaDTO) => void
  /** The screen closed without creating anything. */
  onCancel?: () => void
}

let current: NewDatabaseRequest | null = null
const listeners = new Set<() => void>()
const set = (r: NewDatabaseRequest | null) => {
  current = r
  for (const l of listeners) l()
}

export const openNewDatabase = (r: NewDatabaseRequest): void => set(r)
export const closeNewDatabase = (): void => set(null)
export const getNewDatabase = (): NewDatabaseRequest | null => current
export function subscribeNewDatabase(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}
