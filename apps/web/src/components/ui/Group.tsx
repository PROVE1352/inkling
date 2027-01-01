import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'

// A named surface with rows (docs/UI.md): the look of the workspace menu for a whole screen. Rows are divided by
// room, not by lines. A row is an icon, a clear name, at most one grey line under it and one thing at the end.

export function Group({
  title,
  count,
  tone,
  strong = false,
  action,
  children,
  testId,
  className = '',
  spread,
}: {
  title?: ReactNode
  count?: number
  /** `late`: the name in red (overdue). */
  tone?: 'late'
  /** The name in the colour of text, a little larger: where a screen is made of different things, not of parts of one list. */
  strong?: boolean
  /** A quiet button or link at the right of the name ("See all"). */
  action?: ReactNode
  children: ReactNode
  testId?: string
  className?: string
  /** On a screen with `spread` (Screen.tsx): the width in px that what is inside needs; the window gives what it has. */
  spread?: number
}) {
  const id = useId()
  return (
    <section style={spread ? { maxWidth: `max(var(--nd-column), ${spread}px)` } : undefined} data-testid={testId} data-group={typeof title === 'string' ? title : ''} aria-labelledby={title ? id : undefined} className={className}>
      {title && (
        <div className={`nd-label mb-0.5 ${strong ? 'pl-1 pr-0' : ''}`}>
          <h2 id={id} className={`flex min-w-0 items-center gap-1.5 ${tone === 'late' ? 'text-red-600' : ''} ${strong ? 'text-[0.8125rem] font-semibold text-ink' : ''}`}>
            <span className="truncate">{title}</span>
            {count !== undefined && <span className={`tabular-nums ${strong ? 'font-medium text-sub' : 'font-normal'}`}>{count}</span>}
          </h2>
          {/* as high as a name alone: two of them side by side stand on one line */}
          {action && <span className={`ml-auto flex shrink-0 items-center ${strong ? '-my-2' : ''}`}>{action}</span>}
        </div>
      )}
      <div className="nd-panel">{children}</div>
    </section>
  )
}

/** The words of a row: the name, and at most one line of grey under it. */
export function RowText({ title, sub, done = false }: { title: ReactNode; sub?: ReactNode; done?: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className={`truncate ${done ? 'text-sub line-through' : ''}`}>{title}</span>
      {sub && <span className="flex min-w-0 items-center gap-1 truncate text-xs leading-4 text-sub">{sub}</span>}
    </span>
  )
}

/**
 * One row that does one thing: opens `to`, or calls `onClick`. A row with controls of its own (a checkbox, buttons)
 * is a `<div className="nd-row">` with a button around the RowText.
 */
export function ListRow({
  icon,
  title,
  sub,
  end,
  to,
  onClick,
  current,
  muted,
  testId,
}: {
  icon?: ReactNode
  title: ReactNode
  sub?: ReactNode
  /** a time, a count, a chevron: small and grey */
  end?: ReactNode
  to?: string
  onClick?: () => void
  current?: boolean
  muted?: boolean
  testId?: string
}) {
  const body = (
    <>
      {icon && <span className="flex w-5 shrink-0 justify-center text-[0.9375rem] leading-none text-sub">{icon}</span>}
      <RowText title={title} sub={sub} />
      {end !== undefined && end !== null && (
        <span className="flex max-w-[45%] shrink-0 items-center gap-1 truncate text-xs text-sub">{end}</span>
      )}
    </>
  )
  const shared = { className: `nd-row ${muted ? 'text-sub' : ''}`, 'aria-current': current ? ('true' as const) : undefined, 'data-testid': testId }
  return to ? (
    <Link to={to} {...shared}>
      {body}
    </Link>
  ) : (
    <button type="button" onClick={onClick} {...shared}>
      {body}
    </button>
  )
}
