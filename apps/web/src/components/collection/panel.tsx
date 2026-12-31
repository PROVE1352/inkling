import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { PlusIcon } from '../Icons'

// The small windows of a database (sort and filter, properties, new view, a cell's list) are one box with the
// rows of a menu: a grey name over each part, room between the parts, no lines and no frames (docs/UI.md).

const ROW = 'nd-menu-row flex min-h-8 w-full items-center gap-2 py-1 text-left text-sm hover:bg-hover'
/** One row of a menu: 32px, 14px text, a phone included. */
export const MENU_ROW = `${ROW} text-ink`
/** The row that deletes: last of its group. */
export const MENU_ROW_DANGER = `${ROW} text-red-600`

export function PanelSection({ title, end, children }: { title: ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <section className="nd-db-section">
      <div className="nd-label px-0!">
        <span className="min-w-0 truncate">{title}</span>
        {end && <span className="ml-auto flex items-center gap-1.5 font-normal">{end}</span>}
      </div>
      {children}
    </section>
  )
}

/** "+ Add filter": the quiet button under a part. */
export function PanelAdd({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...rest} className="nd-btn nd-btn-sm nd-btn-quiet nd-tap -ml-2.5">
      <PlusIcon size={14} /> {children}
    </button>
  )
}

/** A select or an input inside a small window. */
export const PANEL_FIELD = 'nd-field nd-db-field'
