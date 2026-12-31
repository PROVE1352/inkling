import { IconButton } from './Button'
import { useT } from '../../i18n'

/** The "?" beside a name: opens the longer explanation under it. What cannot be undone, who can see it and what it
    costs is never behind it. */
export function HelpButton({ open, onToggle, about }: { open: boolean; onToggle: () => void; about: string }) {
  const t = useT()
  return (
    <IconButton label={t('ui.help', { about })} aria-expanded={open} onClick={onToggle} className="-my-1 size-6! rounded-full!">
      <span aria-hidden className="grid size-4 place-items-center rounded-full bg-hover text-xs font-semibold leading-none">
        ?
      </span>
    </IconButton>
  )
}
