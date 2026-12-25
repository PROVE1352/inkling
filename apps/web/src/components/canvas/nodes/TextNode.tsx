import { useEffect, useRef, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import { useT } from '../../../i18n'
import type { RFNodeData } from '../types'
import { useCanvasContext } from '../canvasContext'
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
  const taRef = useRef<HTMLTextAreaElement>(null)

  // Apply remote/external text only when not editing
  useEffect(() => {
    if (!editing) setDraft(d.text ?? '')
  }, [d.text, editing])

  useEffect(() => () => window.clearTimeout(timerRef.current), [])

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
    // Commit to Y with a 300ms debounce
    timerRef.current = window.setTimeout(() => commitText(id, value), 300)
  }

  const finishEdit = () => {
    setEditing(false)
    window.clearTimeout(timerRef.current)
    commitText(id, draft)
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
