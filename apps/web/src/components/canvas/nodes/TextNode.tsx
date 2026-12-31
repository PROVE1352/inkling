import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import { useT } from '../../../i18n'
import type { RFNodeData } from '../types'
import { useCanvasContext } from '../canvasContext'
import { useBeforeHide } from '../useBeforeHide'
import { NodeFrame } from './NodeFrame'

// Text card. Double-click → edit in a textarea (nodrag); resize with NodeResizer.
// While editing, remote changes do not overwrite the draft.
export function TextNode({ id, data, selected }: NodeProps) {
  const t = useT()
  const d = data as RFNodeData
  const { commitText, readOnly } = useCanvasContext()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(d.text ?? '')
  const timerRef = useRef<number | undefined>(undefined)
  /** when the oldest letters that are not in the document yet were typed */
  const sinceRef = useRef(0)
  /** the document has the beginning of what is being typed: the rest belongs to the same undo step */
  const goesOnRef = useRef(false)
  const typedRef = useRef(0)
  const commit = (value: string, rests: boolean) => {
    window.clearTimeout(timerRef.current)
    sinceRef.current = 0
    commitText(id, value, goesOnRef.current)
    goesOnRef.current = !rests
  }
  const taRef = useRef<HTMLTextAreaElement>(null)

  // Apply remote/external text only when not editing
  useEffect(() => {
    if (!editing) setDraft(d.text ?? '')
  }, [d.text, editing])

  // What was typed in the last moment, when the page is left or the tab goes: before the document is let go
  // (its hook cleans up after the layout effects).
  const commitNow = () => {
    if (editing) commit(draft, false)
    else window.clearTimeout(timerRef.current)
  }
  const commitRef = useRef(commitNow)
  useLayoutEffect(() => {
    commitRef.current = commitNow
  })
  useLayoutEffect(() => () => commitRef.current(), [])
  useBeforeHide(commitNow)

  const startEdit = () => {
    setEditing(true)
    requestAnimationFrame(() => {
      taRef.current?.focus()
      taRef.current?.select()
    })
  }

  const onChange = (value: string) => {
    setDraft(value)
    window.clearTimeout(timerRef.current)
    // Commit to Y when the typing rests, and once a second while it does not (docs/adr/3144-*)
    const now = Date.now()
    if (now - typedRef.current >= 300) goesOnRef.current = false
    typedRef.current = now
    sinceRef.current ||= now
    const left = sinceRef.current + 1000 - now
    timerRef.current = window.setTimeout(() => commit(value, left >= 300), Math.max(0, Math.min(300, left)))
  }

  const finishEdit = () => {
    setEditing(false)
    commit(draft, true)
  }

  return (
    <NodeFrame
      data={d}
      selected={selected}
      minWidth={120}
      minHeight={60}
      className="flex p-2.5"
      onDoubleClick={readOnly ? undefined : startEdit}
    >
      {editing ? (
        <textarea
          ref={taRef}
          value={draft}
          onChange={(e) => onChange(e.target.value)}
          onBlur={finishEdit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              finishEdit()
            }
          }}
          className="nd-canvas-text nodrag nowheel m-auto max-h-full max-w-full resize-none bg-transparent text-sm text-ink focus-visible:outline-none"
          placeholder={t('canvas.textPlaceholder')}
        />
      ) : (
        // One short line sits in the middle; longer text fills the card and reads from the left.
        <div className="m-auto max-w-full whitespace-pre-wrap break-words">
          {draft || <span className="text-sub">{t('canvas.emptyCard')}</span>}
        </div>
      )}
    </NodeFrame>
  )
}
