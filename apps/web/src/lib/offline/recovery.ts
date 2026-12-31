// "Bring all back" for recovery items (docs/adr/3044-*). Loaded with the dialog: it brings the socket along.
import * as Y from 'yjs'
import { workspaceKey, type WorkspaceDTO } from '@inkling/shared'
import { t } from '../../i18n'
import { fetchSyncCheck } from './gate'
import { revive, type Choice, type Clash } from './revive'
import { isCanvas, reviveCanvas } from './reviveCanvas'
import { deleteRecovery, outbox } from './runtime'
import type { RecoveryItem } from './store'
import { NotEditable, withLivePage } from './upload'

export type Revived =
  /** back in its page */
  | { kind: 'merged' }
  /** a new page in the private section: the old one is gone, in the trash or not editable */
  | { kind: 'copied'; wsId: string; pageId: string }
  /** the rest is back, these need a choice */
  | { kind: 'ask'; clashes: Clash[] }

export async function reviveItem(item: RecoveryItem, workspaces: readonly WorkspaceDTO[], choose?: ReadonlyMap<string, Choice>): Promise<Revived> {
  const kept = new Y.Doc()
  Y.applyUpdate(kept, item.state)
  const canvas = isCanvas(kept)
  // items of 0.29 and older do not say which paragraphs are this person's
  if (item.localClients?.length && item.reason !== 'unplaced') {
    const page = await fetchSyncCheck(item.pageId)
    if (page.kind === 'ok' && !page.trashed && page.canEdit) {
      try {
        const { clashes } = await withLivePage(item.pageId, (live) => canvas ? reviveCanvas(live, kept, new Set(item.localClients), choose, item.base) : revive(live, kept, new Set(item.localClients), choose))
        if (clashes.length) return { kind: 'ask', clashes }
        await deleteRecovery(item.id)
        return { kind: 'merged' }
      } catch (err) {
        if (!(err instanceof NotEditable)) throw err // else locked since the check: as below
      }
    }
  }
  const members = workspaces.filter((w) => w.role !== 'guest')
  const ws = members.find((w) => w.id === item.wsId) ?? members[0]
  const page =
    ws &&
    (await outbox.create({
      wsId: ws.id,
      kind: canvas ? 'canvas' : 'doc',
      // the same item is the same page, however often it is pressed
      key: workspaceKey('recovered', item.id),
      scope: 'private',
      title: item.reason === 'unplaced' ? item.title : t('offline.revivedTitle', { title: item.title || t('common.untitled') }),
      state: item.state,
    }))
  if (!page) throw new Error(t('offline.reviveNoPlace'))
  await deleteRecovery(item.id)
  void outbox.run()
  return { kind: 'copied', wsId: page.wsId, pageId: page.id }
}
