// "The ink of this page has a newer version" for the open layers and PDF previews (docs/adr/2813-*). The
// server sends {t:'ink', v} on the page's collab document after a save; the strokes come from the same
// GET as before. A tab that has that version already (it made the save) asks for nothing.
import type { QueryClient } from '@tanstack/react-query'
import type { InkDTO } from '@inkling/shared'
import { createNoticeRefresher } from './pageNotices'

/** Notices closer than this become one read. */
const DELAY_MS = 150
/** While this tab's own save is on its way: look again after it, it may be the version announced. */
const SAVING_MS = 250

/** Whether the ink in hand is the announced version or a later one. An unreadable notice counts as news. */
export function hasInkVersion(ink: Pick<InkDTO, 'updatedAt'> | undefined, payload: string): boolean {
  let v: unknown
  try {
    v = (JSON.parse(payload) as { v?: unknown }).v
  } catch {
    return false
  }
  const at = typeof v === 'string' ? Date.parse(v) : Number.NaN
  return !!ink?.updatedAt && Date.parse(ink.updatedAt) >= at
}

const watchers = new WeakMap<QueryClient, (pageId: string) => () => void>()

/** Reads the page's ink again when the server announces a newer version. Returns the unwatch. */
export function watchInkNotices(qc: QueryClient, pageId: string, keyOf: (pageId: string) => readonly unknown[]): () => void {
  let watch = watchers.get(qc)
  if (!watch) {
    const refresh = (id: string, payload: string): void => {
      if (qc.isMutating({ mutationKey: ['inkSave', id] })) {
        setTimeout(() => refresh(id, payload), SAVING_MS)
        return
      }
      if (hasInkVersion(qc.getQueryData<InkDTO>(keyOf(id)), payload)) return
      void qc.invalidateQueries({ queryKey: keyOf(id) })
    }
    watch = createNoticeRefresher('ink', refresh, DELAY_MS)
    watchers.set(qc, watch)
  }
  return watch(pageId)
}
