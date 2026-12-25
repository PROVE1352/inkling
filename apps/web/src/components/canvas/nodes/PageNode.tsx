import { useNavigate } from 'react-router'
import type { NodeProps } from '@xyflow/react'
import { usePages } from '../../../api'
import { useT } from '../../../i18n'
import { PageIconGlyph } from '../../PageIconGlyph'
import { LinkIcon } from '../../Icons'
import type { RFNodeData } from '../types'
import { useCanvasContext } from '../canvasContext'
import { NodeFrame } from './NodeFrame'

// Page link card. Title/icon are looked up live from the pages cache. Click → navigate to that page.
export function PageNode({ data, selected }: NodeProps) {
  const t = useT()
  const d = data as RFNodeData
  const { wsId } = useCanvasContext()
  const navigate = useNavigate()
  const pages = usePages(wsId)
  const target = (pages.data ?? []).find((p) => p.id === d.pageId)

  const open = () => {
    if (d.pageId) navigate(`/w/${wsId}/p/${d.pageId}`)
  }

  return (
    <NodeFrame
      data={d}
      selected={selected}
      minWidth={140}
      minHeight={44}
      className="flex items-center justify-center gap-2 px-3"
      onDoubleClick={open}
    >
      <span className="flex shrink-0 text-[15px] leading-none">
        {target ? <PageIconGlyph page={target} size={15} /> : <LinkIcon size={15} className="text-sub" />}
      </span>
      <button
        type="button"
        onClick={open}
        className="nodrag min-w-0 truncate text-left font-medium hover:text-accent"
        title={target?.title || t('canvas.deletedPage')}
      >
        {target ? target.title || t('common.untitled') : t('canvas.deletedPage')}
      </button>
    </NodeFrame>
  )
}
