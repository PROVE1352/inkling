import { useState } from 'react'
import * as Y from 'yjs'
import type { UserDTO } from '@inkling/shared'
import { LocalDocEditor } from '../../components/CollabEditor'
import { cardsOf, isCanvas } from './reviveCanvas'
import type { RecoveryItem } from './store'

/** A recovery item's document, read-only, in the page editor (select and copy what you need); of a canvas the words on its cards. */
export function RecoveryPreview({ item, me }: { item: RecoveryItem; me: UserDTO }) {
  const [doc] = useState(() => {
    const d = new Y.Doc()
    Y.applyUpdate(d, item.state)
    return d
  })
  if (isCanvas(doc)) {
    return (
      <ul className="flex flex-col gap-1 p-1 text-sm text-ink">
        {cardsOf(doc).map((c) => (
          <li key={c.id} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {c.text}
          </li>
        ))}
      </ul>
    )
  }
  return <LocalDocEditor doc={doc} wsId={item.wsId} uploadPageId={item.pageId} me={me} readOnly />
}
