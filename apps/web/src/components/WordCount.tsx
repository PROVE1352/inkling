import { useEffect, useState } from 'react'
import type { InklingEditor } from './CollabEditor'
import { useT } from '../i18n'
import { countText, type Counts } from '../lib/wordCount'

// Extract plain text from the ProseMirror doc in one pass and count it (newline between blocks, space for atom nodes).
// Much cheaper than editor.document (block JSON conversion).
function count(editor: InklingEditor): Counts {
  const doc = editor.prosemirrorState.doc
  return countText(doc.textBetween(0, doc.content.size, '\n', ' '))
}

// Not counted on every keystroke: onChange is debounced by 1 s so we count once after typing stops (saves memory/CPU).
/** The page's word and character counts; null until the first count, or without an editor. */
export function useWordCounts(editor: InklingEditor | null, firstDelay = 0): Counts | null {
  const [counts, setCounts] = useState<Counts | null>(null)

  useEffect(() => {
    if (!editor) return
    let t: number | undefined
    const run = () => {
      try {
        setCounts(count(editor))
      } catch {
        // e.g. right after the editor is destroyed — count again on the next change
      }
    }
    t = window.setTimeout(run, firstDelay)
    const unsub = editor.onChange(() => {
      window.clearTimeout(t)
      t = window.setTimeout(run, 1000)
    })
    return () => {
      window.clearTimeout(t)
      unsub?.()
    }
  }, [editor, firstDelay])

  return editor ? counts : null
}

// Status line at the document's bottom right — word / character count (setting "Show word count"). Not drawn on
// phones, where it covered the end of the last line: there the right panel's properties have it.
export function WordCount({ editor }: { editor: InklingEditor }) {
  const tr = useT()
  // Defer the first count too, until sync is roughly done (avoids repeated counting during initial load)
  const counts = useWordCounts(editor, 1000)

  if (!counts) return null
  return (
    <div
      data-word-count
      className="pointer-events-none absolute bottom-2 max-sm:hidden right-4 z-10 select-none rounded-md bg-app/80 px-2 py-0.5 text-[11px] tabular-nums text-sub backdrop-blur-sm"
    >
      {tr('wordCount.words', { count: counts.words })} · {tr('wordCount.chars', { count: counts.chars })}
    </div>
  )
}
