import { MiniMap, Panel, useReactFlow, useStore, type FitViewOptions } from '@xyflow/react'
import { useT } from '../../i18n'
import { FitIcon, LockIcon, MinusIcon, PlusIcon } from '../Icons'
import { resolveColor } from './canvasColors'
import type { RFNodeData } from './types'

/** All cards on screen: clear of the toolbar, and never blown up (two cards used to fill the window at 200%). */
export const FIT_VIEW: FitViewOptions = {
  maxZoom: 1,
  padding: { top: '76px', right: '32px', bottom: '64px', left: '32px' },
}

const button =
  'flex h-8 w-8 items-center justify-center rounded-md text-sub transition-colors duration-150 hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-40 max-sm:h-10 max-sm:w-10'

/** Zoom, fit, and "hold still" (nothing moves by accident while looking around). */
export function CanvasControls({
  still,
  onStill,
}: {
  still: boolean
  /** Absent when the page is read-only: nothing moves anyway */
  onStill?: (still: boolean) => void
}) {
  const t = useT()
  const flow = useReactFlow()
  const atMin = useStore((s) => s.transform[2] <= s.minZoom)
  const atMax = useStore((s) => s.transform[2] >= s.maxZoom)
  const item = (label: string, icon: React.ReactNode, onClick: () => void, extra: { disabled?: boolean; pressed?: boolean } = {}) => (
    <button
      type="button"
      onClick={onClick}
      disabled={extra.disabled}
      aria-pressed={extra.pressed}
      aria-label={label}
      title={label}
      className={`${button} ${extra.pressed ? '!bg-accent-soft !text-accent' : ''}`}
    >
      {icon}
    </button>
  )
  return (
    <Panel position="bottom-left">
      <div
        role="group"
        aria-label={t('canvas.a11yControls')}
        className="flex flex-col gap-0.5 rounded-lg border border-line bg-app p-1 shadow-md"
      >
        {item(t('canvas.a11yZoomIn'), <PlusIcon size={16} />, () => void flow.zoomIn({ duration: 150 }), { disabled: atMax })}
        {item(t('canvas.a11yZoomOut'), <MinusIcon size={16} />, () => void flow.zoomOut({ duration: 150 }), { disabled: atMin })}
        {item(t('canvas.a11yFitView'), <FitIcon size={16} />, () => void flow.fitView({ ...FIT_VIEW, duration: 200 }))}
        {onStill && item(t('canvas.a11yInteractive'), <LockIcon size={16} />, () => onStill(!still), { pressed: still })}
      </div>
    </Panel>
  )
}

/** The overview, only while some card is outside the window (and not on a phone, where it covered half the canvas). */
export function CanvasMiniMap() {
  const needed = useStore((s) => {
    const [tx, ty, k] = s.transform
    for (const n of s.nodeLookup.values()) {
      const { x, y } = n.internals.positionAbsolute
      const w = n.measured.width ?? n.width ?? 0
      const h = n.measured.height ?? n.height ?? 0
      if (x * k + tx < 0 || y * k + ty < 0 || (x + w) * k + tx > s.width || (y + h) * k + ty > s.height) return true
    }
    return false
  })
  if (!needed) return null
  return (
    <MiniMap
      className="nd-fade max-sm:!hidden"
      style={{ width: 168, height: 112 }}
      pannable
      zoomable
      nodeBorderRadius={12}
      nodeColor={(n) => {
        const c = resolveColor((n.data as RFNodeData).color)
        return c ? `color-mix(in srgb, ${c} 45%, var(--color-app))` : 'color-mix(in srgb, var(--color-sub) 32%, var(--color-app))'
      }}
    />
  )
}
