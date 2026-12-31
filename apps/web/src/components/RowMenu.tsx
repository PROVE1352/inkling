import { useRef, useState, type ReactNode } from 'react'
import { ChevronDownIcon, MoreHorizontalIcon } from './Icons'
import { MENU_BOX, MenuList, type MenuEntry } from './MenuList'
import { Popover } from './Popover'
import { Button, IconButton } from './ui/Button'

/**
 * Everything that can be done to one row of a settings list, behind one button at its end: a word with an arrow (the
 * role of a member) or the three dots. One control in a row instead of five, and room for what a row will learn later.
 */
export function RowMenu({
  label,
  groups,
  children,
  disabled,
  testId,
}: {
  /** what the button does, with the name of the row in it */
  label: string
  groups: MenuEntry[][]
  /** the present value, shown on the button */
  children?: ReactNode
  disabled?: boolean
  testId?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState<'list' | 'first' | null>(null)
  if (groups.every((g) => g.length === 0)) return children ? <span className="shrink-0 px-2 text-xs text-sub">{children}</span> : null
  const press = {
    'aria-haspopup': 'menu' as const,
    'aria-expanded': !!open,
    'data-testid': testId,
    disabled,
    // a click made by Enter or Space has no click count
    onClick: (e: { detail: number }) => setOpen((o) => (o ? null : e.detail === 0 ? 'first' : 'list')),
  }
  return (
    <span ref={ref} className="flex shrink-0">
      {children ? (
        <Button size="sm" variant="quiet" aria-label={label} title={label} {...press} className="pr-1.5!">
          {children}
          <ChevronDownIcon size={14} />
        </Button>
      ) : (
        <IconButton label={label} {...press}>
          <MoreHorizontalIcon size={18} />
        </IconButton>
      )}
      {open && (
        <Popover anchorRef={ref} align="end" onClose={() => setOpen(null)} className={MENU_BOX}>
          <MenuList groups={groups} label={label} onClose={() => setOpen(null)} focus={open} />
        </Popover>
      )}
    </span>
  )
}
