import type { ReactNode } from 'react'

/** Nothing here (docs/UI.md): what would be here, and one button for the next step. No second paragraph. */
export function EmptyState({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" data-testid="empty-state">
      {icon && <span className="grid size-11 place-items-center rounded-lg bg-hover text-sub">{icon}</span>}
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-[0.9375rem] font-medium text-ink">{title}</p>
        {hint && <p className="text-sm text-balance break-keep text-sub">{hint}</p>}
      </div>
      {action}
    </div>
  )
}
