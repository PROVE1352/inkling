import { useEffect } from 'react'
import type * as Y from 'yjs'
import type { UserDTO } from '@inkling/shared'
import { userColor } from '../../lib/colors'
import { useCollabDoc, type BlockedReason, type CollabDoc } from '../../lib/useCollabDoc'

export type CanvasDoc = CollabDoc & {
  cnodes: Y.Map<unknown>
  cedges: Y.Map<unknown>
}

type AwarenessLike = {
  setLocalStateField: (field: string, value: unknown) => void
}

// Canvas counterpart of the BlockNote collaborative editor's doc hook: the same document, device copy and connection
// (lib/useCollabDoc.ts, docs/adr/3144-*), with Y.Map('cnodes'/'cedges') instead of an XmlFragment.
export function useCanvasDoc(page: { pageId: string; wsId: string; title?: string }, me: UserDTO, onReopen: (why: BlockedReason | null) => void): CanvasDoc {
  const collab = useCollabDoc({ ...page, userId: me.id, onReopen })
  const { doc, provider } = collab
  const cnodes = doc.getMap('cnodes') as Y.Map<unknown>
  const cedges = doc.getMap('cedges') as Y.Map<unknown>

  // Set the awareness user field so I show up in the presence list (there is no BlockNote here to fill it —
  // used by OnlineUsers / the top-bar avatars). Separate effect: a rename updates the field in place.
  useEffect(() => {
    const awareness = provider?.awareness as AwarenessLike | null | undefined
    // `id`: presence shows the member's status (docs/adr/1846-*)
    awareness?.setLocalStateField('user', { name: me.name, color: userColor(me.id), id: me.id })
  }, [provider, me.name, me.id])

  return { ...collab, cnodes, cedges }
}
