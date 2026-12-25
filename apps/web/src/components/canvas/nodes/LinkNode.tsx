import type { NodeProps } from '@xyflow/react'
import type { RFNodeData } from '../types'
import { LinkIcon } from '../../Icons'
import { NodeFrame } from './NodeFrame'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// Block dangerous schemes such as javascript:/data: — only http/https/mailto open in a new tab.
function isSafeUrl(url: string): boolean {
  try {
    const scheme = new URL(url).protocol
    return scheme === 'http:' || scheme === 'https:' || scheme === 'mailto:'
  } catch {
    return false
  }
}

// URL card (simple form: shows the domain). Click → new tab.
export function LinkNode({ data, selected }: NodeProps) {
  const d = data as RFNodeData
  const url = d.url ?? ''

  const open = () => {
    if (url && isSafeUrl(url)) window.open(url, '_blank', 'noopener,noreferrer')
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
      <LinkIcon size={15} className="shrink-0 text-sub" />
      <button
        type="button"
        onClick={open}
        className="nodrag min-w-0 truncate text-left text-accent hover:underline"
        title={url}
      >
        {hostOf(url)}
      </button>
    </NodeFrame>
  )
}
