import { useEffect, useRef, useState } from 'react'
import { useHoldRows } from '../../../lib/rowsNotices'

/** Fields open now that hold something not saved yet (docs/adr/2834-*). */
const open = new Set<() => boolean>()

if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', (e) => {
    // saved as if one had left the field; the browser asks, so the request gets out
    if (![...open].map((save) => save()).some(Boolean)) return
    e.preventDefault()
    e.returnValue = ''
  })

/**
 * The text of a cell while it is typed. Saved when the field is left, and also when the field goes away under the
 * typing: a view switched or a block moved by someone else, the back button. Only what was changed here is saved,
 * compared with the text the field opened with: a field that was only looked at must not put an older value back.
 */
export function useCellDraft(value: string, onSave: (next: string) => void) {
  const [draft, setDraft] = useState<string | null>(null)
  useHoldRows(draft !== null)
  const now = useRef<{ from: string; text: string } | null>(null)
  const saveRef = useRef(onSave)
  saveRef.current = onSave

  const [end] = useState(() => (save: boolean): boolean => {
    const d = now.current
    now.current = null
    if (!save || !d || d.text.trim() === d.from.trim()) return false
    saveRef.current(d.text.trim())
    return true
  })
  useEffect(() => {
    const leave = () => end(true)
    open.add(leave)
    return () => {
      open.delete(leave)
      leave()
    }
  }, [end])

  return {
    /** null: not being edited */
    draft,
    start: () => {
      now.current = { from: value, text: value }
      setDraft(value)
    },
    change: (text: string) => {
      if (now.current) now.current.text = text
      else now.current = { from: value, text } // typing goes on after an unanswered "leave the page?"
      setDraft(text)
    },
    commit: () => {
      end(true)
      setDraft(null)
    },
    cancel: () => {
      end(false)
      setDraft(null)
    },
  }
}
