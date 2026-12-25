import { useEffect, useMemo, useState } from 'react'
import { lookupBlocks } from '../../lib/blockLookup'
import type { InklingEditor } from '../CollabEditor'

type Doc = Parameters<typeof lookupBlocks>[0]

/**
 * The text of the blocks `ids` in the open page, kept up to date while people write (docs/adr/2652-*).
 * Null while the body may still be incomplete (loading, offline before the first sync, a page that needs a
 * newer app): an id that is missing then says nothing. After that a missing id means the block is gone.
 */
export function useBlockTexts(editor: InklingEditor | null, ids: string[], bodySynced: boolean): ReadonlyMap<string, string> | null {
  // The body of this editor was complete once. It stays so when the connection drops.
  const [whole, setWhole] = useState<InklingEditor | null>(null)
  useEffect(() => {
    if (!editor || !bodySynced || whole === editor) return
    // the synced document reaches the editor view a moment later
    const timer = window.setTimeout(() => setWhole(editor), 500)
    return () => window.clearTimeout(timer)
  }, [editor, bodySynced, whole])

  const [tick, setTick] = useState(0)
  const any = ids.length > 0
  useEffect(() => {
    if (!editor || !any) return
    let timer: number | undefined
    const unsub = editor.onChange(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setTick((v) => v + 1), 300)
    })
    return () => {
      window.clearTimeout(timer)
      unsub?.()
    }
  }, [editor, any])

  const key = [...new Set(ids)].sort().join('\n')
  return useMemo(
    () => (editor && whole === editor ? lookupBlocks(editor.prosemirrorState.doc as unknown as Doc, new Set(key ? key.split('\n') : [])) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor, whole, key, tick],
  )
}
