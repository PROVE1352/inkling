import { useT } from '../i18n'

/** An AI waits for this person's answer. The amber of the notice in the sidebar: a blue dot on a bar's icon says what is set on the page (shared, locked). */
export function WaitingDot({ count, inline = false, className = '' }: { count: number; /** in a row, not on an icon */ inline?: boolean; className?: string }) {
  const t = useT()
  return (
    <span className={className} data-testid="ai-waiting">
      <span
        aria-hidden
        className={`block size-2 rounded-full bg-amber-600 dark:bg-amber-400 ${inline ? '' : 'absolute -right-1 -top-1'}`}
      />
      <span className="sr-only">, {t('aiAccess.waiting', { count })}</span>
    </span>
  )
}
