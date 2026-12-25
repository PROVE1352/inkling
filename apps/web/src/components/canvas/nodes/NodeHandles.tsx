import { Handle, Position } from '@xyflow/react'
import type { Side } from '../types'
import { useCanvasContext } from '../canvasContext'

// Connection points on all four sides. Each side has both a source and a target handle, so edges can go either way.
// Handle id = side name → mapped to fromSide/toSide in onConnect. Drawn by canvas.css: the box ends exactly on the
// card's border, where React Flow starts the line, and the dot sits across it.
const SIDES: { side: Side; position: Position }[] = [
  { side: 'top', position: Position.Top },
  { side: 'right', position: Position.Right },
  { side: 'bottom', position: Position.Bottom },
  { side: 'left', position: Position.Left },
]

export function NodeHandles() {
  const { readOnly } = useCanvasContext()
  // Read-only: handles stay mounted (edges resolve their side handle ids), just invisible and inert.
  const cls = readOnly ? 'nd-canvas-dot nd-canvas-dot-off' : 'nd-canvas-dot'
  return SIDES.map(({ side, position }) => (
    <span key={side}>
      <Handle type="target" id={side} position={position} isConnectable={!readOnly} className={cls} />
      <Handle type="source" id={side} position={position} isConnectable={!readOnly} className={cls} />
    </span>
  ))
}
