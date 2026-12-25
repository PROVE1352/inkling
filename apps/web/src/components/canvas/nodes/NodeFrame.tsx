import type { CSSProperties, ReactNode } from 'react'
import { NodeResizer, useStore } from '@xyflow/react'
import type { RFNodeData } from '../types'
import { borderColor, tintBackground } from '../canvasColors'
import { useCanvasContext } from '../canvasContext'
import { inkOn, type Holder } from '../liveMoves'
import { NodeHandles } from './NodeHandles'

/** The name of whoever moves this card, the same size at every zoom. */
function HolderName({ holder }: { holder: Holder }) {
  const zoom = useStore((s) => s.transform[2])
  if (!holder.name) return null
  return (
    <span
      className="nd-canvas-holder pointer-events-none absolute bottom-full left-0 max-w-40 truncate rounded-md px-1.5 py-0.5 text-xs font-medium"
      style={{ background: holder.color, color: inkOn(holder.color), transform: `scale(${1 / zoom})` }}
    >
      {holder.name}
    </span>
  )
}

/**
 * The card every node type draws in: surface, colour, connection points, resize corners, and the ring around
 * a selected card or one somebody else holds (canvas.css). The content sits in its own box: the connection points
 * used to be siblings of the text in one flex row, and their gaps pushed it off centre.
 */
export function NodeFrame({
  data,
  selected,
  minWidth,
  minHeight,
  plain = false,
  className = '',
  onDoubleClick,
  children,
}: {
  data: RFNodeData
  selected: boolean | undefined
  minWidth: number
  minHeight: number
  /** No tint (an image card) */
  plain?: boolean
  className?: string
  onDoubleClick?: () => void
  children: ReactNode
}) {
  const { readOnly } = useCanvasContext()
  const holder = data.heldBy
  return (
    <div
      className="nd-canvas-card group relative h-full w-full rounded-lg border text-sm text-ink shadow-sm"
      data-selected={selected || undefined}
      data-held-by={holder ? '' : undefined}
      style={
        {
          borderColor: borderColor(data.color),
          background: plain ? 'var(--color-pop)' : tintBackground(data.color),
          ...(holder ? { '--nd-holder': holder.color } : {}),
        } as CSSProperties
      }
      onDoubleClick={onDoubleClick}
    >
      <div className={`h-full w-full overflow-hidden rounded-[inherit] ${className}`}>{children}</div>
      <NodeResizer isVisible={selected && !readOnly} minWidth={minWidth} minHeight={minHeight} />
      <NodeHandles />
      {holder && <HolderName holder={holder} />}
    </div>
  )
}
