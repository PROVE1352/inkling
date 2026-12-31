import type { ReactNode, RefObject } from 'react'
import { useHoldRows } from '../../../lib/rowsNotices'
import { Popover } from '../../Popover'
import { useInGrid } from '../gridContext'

/** The list a select, person or relation cell opens. In the table Tab goes on to the next cell. */
export function CellPopup(props: {
  anchorRef: RefObject<HTMLElement | null>
  onClose: () => void
  className: string
  children: ReactNode
}) {
  const inGrid = useInGrid()
  useHoldRows(true)
  return <Popover {...props} trapTab={!inGrid} data-cell-popup="" />
}
