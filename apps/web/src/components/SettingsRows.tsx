import { createContext, useContext, useState, type ReactNode } from 'react'
import { useT } from '../i18n'
import { buttonClass } from './ui/Button'
import { HelpButton } from './ui/Help'
import { Switch } from './ui/Switch'

// Settings rows shared by the personal settings screen and the workspace settings screen (docs/UI.md, docs/adr/2947-*): the
// name of a group, rows divided by room instead of lines and without a box, the control at the right. The frame reads
// `data-group` for the names in its list and `data-row` for its search.
//
// The personal settings screen (pages/Settings.tsx) wraps each category in <SettingsFlat>, which leaves out the
// name of a group when the category heading already says it.

/** The size of a button at the right of a settings row (a button of components/ui). New code uses <Button size="sm">. */
export const ROW_BUTTON_SIZE = buttonClass('default', 'sm')
export const ROW_BUTTON = ROW_BUTTON_SIZE

/** Korean breaks between words, not inside them; an address without spaces still breaks. */
const WORDS = 'break-keep [overflow-wrap:anywhere]'

type FlatCtx = {
  /** Group titles to leave out: `true` = all of them (the category heading already names the one group). */
  omitTitle: string | true
} | null

const SettingsFlatContext = createContext<FlatCtx>(null)

/** Inside the personal settings screen (flat rows instead of boxes). */
export function useSettingsFlat(): boolean {
  return useContext(SettingsFlatContext) !== null
}

export function SettingsFlat({ omitTitle, children }: { omitTitle: string | true; children: ReactNode }) {
  return <SettingsFlatContext.Provider value={{ omitTitle }}>{children}</SettingsFlatContext.Provider>
}

export function Group({
  title,
  desc,
  help,
  note,
  empty,
  children,
}: {
  title?: string
  /** One grey line under the name, about every row of the group. */
  desc?: ReactNode
  /** How the whole group works, behind a "?" beside its name. */
  help?: ReactNode
  /** One grey line under the rows (a limit). */
  note?: ReactNode
  /** Nothing to choose here: said beside the name, on one line, instead of the rows. */
  empty?: ReactNode
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const flat = useContext(SettingsFlatContext)
  const showTitle = !!title && (!flat || (flat.omitTitle !== true && flat.omitTitle !== title))
  const Heading = flat ? 'h3' : 'h2'
  return (
    <section className={WORDS} data-group={showTitle ? title : ''}>
      {(showTitle || empty) && (
        <div className="mb-1 flex min-h-8 flex-wrap items-center gap-x-3 px-4">
          {showTitle && (
            <span className="flex items-center gap-1">
              <Heading className="text-base font-semibold text-ink">{title}</Heading>
              {help && <HelpButton open={open} onToggle={() => setOpen((v) => !v)} about={title ?? ''} />}
            </span>
          )}
          {empty && <p className="min-w-0 text-[0.8125rem] leading-normal text-sub">{empty}</p>}
        </div>
      )}
      <div className="nd-panel px-0!">
        {desc && <p className="px-4 pb-2 text-[0.8125rem] leading-relaxed text-sub">{desc}</p>}
        {help && open && <div className="px-4 pb-2 text-[0.8125rem] leading-relaxed text-sub">{help}</div>}
        {children}
      </div>
      {note && <p className="px-4 pb-3 pt-1 text-[0.8125rem] leading-relaxed text-sub">{note}</p>}
    </section>
  )
}

/** About two lines of the settings window. */
const HELP_AS_LINE = 100

export function Row({
  title,
  desc,
  help,
  children,
  id,
  deviceOnly,
  stack,
}: {
  title: ReactNode
  /** One short line that is always read: the present state, or what cannot be undone. */
  desc?: ReactNode
  /** How it works, for whoever asks: behind a "?" beside the title (which has to be a string then). */
  help?: ReactNode
  children?: ReactNode
  id?: string
  /** Saved in this browser only (lib/prefs), not on the account: the line under the name says it. */
  deviceOnly?: boolean
  /** Wide control (slider, select): on a phone it goes on its own line under the text instead of squeezing it. */
  stack?: boolean
}) {
  const [open, setOpen] = useState(false)
  const t = useT()
  // a short explanation is simply there, as the one grey line; "?" is for what would push the rows apart
  if (!desc && typeof help === 'string' && help.length <= HELP_AS_LINE) {
    desc = help
    help = undefined
  }
  if (deviceOnly) desc = desc ? <>{desc} {t('settings.deviceOnly')}</> : t('settings.deviceOnly')
  return (
    <div className="px-4 py-3" data-pref={id} data-row={typeof title === 'string' ? title : undefined}>
      <div className={`flex min-h-7 gap-4 ${stack ? 'flex-col items-stretch justify-center gap-2 sm:flex-row sm:items-center sm:gap-4' : 'items-center'}`}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 text-[length:var(--nd-row-text)] font-medium leading-6 text-ink">
            <span className="min-w-0">{title}</span>
            {help && <HelpButton open={open} onToggle={() => setOpen((v) => !v)} about={typeof title === 'string' ? title : ''} />}
          </div>
          {desc && <div className="text-[0.8125rem] leading-normal text-sub">{desc}</div>}
        </div>
        {children !== undefined && children !== null && children !== false && (
          <div className={`flex shrink-0 flex-wrap items-center gap-2 ${stack ? 'sm:justify-end' : 'justify-end'}`}>{children}</div>
        )}
      </div>
      {help && open && <div className="mt-1.5 flex flex-col gap-1.5 text-[0.8125rem] leading-relaxed text-sub">{help}</div>}
    </div>
  )
}

/** The switch of components/ui, under the name the settings sections know. */
export const Toggle = Switch

/**
 * One width for every settings select so the right-hand column lines up (wider labels still grow it).
 * On a phone it fills the space it is given (a stacked row's full width).
 */
export const SELECT_CLASS =
  'nd-field min-w-[9rem] max-sm:flex-1 sm:min-w-[12rem]'

export function Select<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled,
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  label: string
  disabled?: boolean
}) {
  return (
    <select
      value={value}
      aria-label={label}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as T)}
      className={SELECT_CLASS}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
