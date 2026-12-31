import type { ReactNode } from 'react'
import { InfoIcon, WarningIcon } from '../Icons'

/**
 * One line of news over the content (docs/UI.md). `info`: good to know; `warn`: something works differently until it
 * is dealt with; `danger`: it failed or will be lost. A setting that is merely off is none of these.
 */
export function Notice({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warn' | 'danger'
  children: ReactNode
  /** one small button */
  action?: ReactNode
}) {
  return (
    <div className="nd-notice" data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'}>
      {tone === 'info' ? <InfoIcon size={16} /> : <WarningIcon size={16} />}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      {action}
    </div>
  )
}
