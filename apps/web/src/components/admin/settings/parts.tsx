import { useEffect, useId, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ServerSettingDTO } from '@inkling/shared'
import { t, useT } from '../../../i18n'
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, LockIcon } from '../../Icons'
import { Select, Toggle } from '../../SettingsRows'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Field'
import { useCopy } from '../adminParts'
import { setDraft, useDrafts } from './store'
import { choiceLabel, isGb, settingLabel, unitOf, valueText } from './words'

// The rows of the server settings (docs/adr/3210-*): a name, one grey line, and its control. What the file decides is
// shown with a lock and the name of the variable; what cannot be read says so under the row.

/** What is chosen now: the unsaved value, else the server's. */
export function useValue(s: ServerSettingDTO): { value: string | null; changed: boolean; bad: boolean } {
  const d = useDrafts()[s.name]
  return d ? { value: d.value ?? s.default, changed: true, bad: !!d.bad } : { value: s.value, changed: false, bad: false }
}

export const Env = ({ children }: { children: ReactNode }) => <code className="whitespace-nowrap font-mono text-xs text-sub">{children}</code>

export const CHANGED = { outline: '2px solid var(--color-accent)', outlineOffset: '-1px' }

/**
 * One setting as a row. `sub`: the grey line; `under`: anything below it, like a meter; `warn`: what saving it would do.
 * `wide`: the control goes under the text on a phone.
 */
export function SettingRow({ s, sub, under, warn, wide, children }: { s: ServerSettingDTO; sub?: ReactNode; under?: ReactNode; warn?: ReactNode; wide?: boolean; children: ReactNode }) {
  const label = settingLabel(s.name)
  const { bad } = useValue(s)
  const side = wide && !s.lockedBy
  return (
    <div className="px-4 py-3" data-row={label} data-setting={s.name}>
      <div className={`flex min-h-7 ${side ? 'flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:gap-4' : 'items-center gap-4'}`}>
        <div className="min-w-0 flex-1">
          <div className="text-[length:var(--nd-row-text)] font-medium leading-6 text-ink">{label}</div>
          {s.lockedBy ? <Env>{s.lockedBy}</Env> : sub && <div className="text-[0.8125rem] leading-normal text-sub">{sub}</div>}
          {!s.lockedBy && under}
        </div>
        <div className={`flex shrink-0 items-center ${side ? 'sm:justify-end' : 'justify-end'}`}>{s.lockedBy ? <Locked s={s} /> : children}</div>
      </div>
      {!s.lockedBy && <Trouble s={s} bad={bad} warn={warn} />}
    </div>
  )
}

export function Locked({ s }: { s: ServerSettingDTO }) {
  const t = useT()
  return (
    <span className="flex max-w-[14rem] items-center gap-2 text-sm text-sub sm:max-w-[22rem]">
      <span className="min-w-0 truncate">{valueText(s.name, s.value, s)}</span>
      <LockIcon size={15} className="shrink-0" aria-hidden={undefined} role="img" aria-label={t('serverSettings.inFile')} />
    </span>
  )
}

/** Under a row, in red: not a value it can have, a stored one that cannot be read, or what saving would do. */
export function Trouble({ s, bad, warn }: { s: ServerSettingDTO; bad?: boolean; warn?: ReactNode }) {
  const t = useT()
  const touched = useDrafts()[s.name]
  const say = bad ? hintOf(s) : (warn ?? null)
  return (
    <>
      {say && <p role="alert" className="mt-1.5 text-[0.8125rem] leading-normal text-red-600">{say}</p>}
      {s.broken && !touched && (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] leading-normal text-red-600">
          {t('serverSettings.broken', { value: valueText(s.name, s.value, s) })}
          <Button size="sm" onClick={() => setDraft(s, s.value)}>{t('serverSettings.keepThis')}</Button>
        </div>
      )}
    </>
  )
}

function hintOf(s: ServerSettingDTO): string {
  if (s.https) return t('serverSettings.bad.https')
  if (s.kind === 'host' || s.kind === 'url' || s.kind === 'mailbox' || s.kind === 'domains') return t(`serverSettings.bad.${s.kind}`)
  if (s.kind === 'contact') return t('serverSettings.badContact')
  if (s.max === undefined || s.min === undefined) return t('serverSettings.tooLong', { max: s.max ?? 0 })
  return t('serverSettings.range', { min: valueText(s.name, String(s.min), s), max: valueText(s.name, String(s.max), s) })
}

/** What the server will take (settings/registry.ts readSetting), so that a typing mistake is said here already. */
function fits(s: ServerSettingDTO, text: string): boolean {
  if (s.kind === 'count' || s.kind === 'megabytes') {
    if (!(s.kind === 'count' ? /^\d{1,12}$/ : /^\d{1,12}(\.\d{1,3})?$/).test(text)) return false
    return Number(text) >= (s.min ?? 0) && Number(text) <= (s.max ?? Infinity)
  }
  if (s.kind === 'contact') return text.length <= (s.max ?? 300) && (/^https:\/\/[^\s]+$/i.test(text) || /^(mailto:)?[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(text))
  if ([...text].length > (s.max ?? Infinity)) return false
  if (s.kind === 'host') return /^[a-z0-9_:]([a-z0-9._:-]*[a-z0-9_])?$/i.test(text)
  if (s.https) return /^(https:\/\/[^\s#@?/]+|http:\/\/(localhost|[^\s#@?/:]+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?)(\/[^\s#@?]*)?$/i.test(text)
  if (s.kind === 'url') return /^https?:\/\/[^\s#@?]+(\?api-version=[^\s#&]*)?$/i.test(text)
  if (s.kind === 'mailbox') return /^(?:[^<>@]*<[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/.test(text)
  if (s.kind === 'domains') return text.split(/[\s,]+/).filter(Boolean).every((d) => /^@?[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z0-9-]{2,}$/i.test(d))
  return true
}

const GB = 1024
/** A storage limit is typed in GB when that says it without a long fraction. */
const inGb = (s: ServerSettingDTO, value: string | null) => s.kind === 'megabytes' && (s.max ?? 0) >= 1000 * GB && s.default === null && (value === null || isGb(Number(value)))

/** A number with its unit in one field. Empty = the default, which stands there in grey. */
export function Num({ s }: { s: ServerSettingDTO }) {
  const t = useT()
  const { value, changed, bad } = useValue(s)
  const [gb] = useState(() => inGb(s, value))
  const show = (v: string | null) => (v === null || (!changed && v === s.default && !s.stored) ? '' : gb ? String(Number(v) / GB) : v)
  // while typing, the text stands as typed ("1." on the way to "1.5")
  const [typed, setTyped] = useState<string | null>(null)
  useEffect(() => {
    if (!changed) setTyped(null)
  }, [changed, s.rev])
  const type = (raw: string) => {
    const text = raw.replace(/[\s,]/g, '')
    setTyped(raw)
    if (!text) return setDraft(s, null)
    const mb = gb && /^\d+(\.\d+)?$/.test(text) ? String(Math.round(Number(text) * GB * 1000) / 1000) : text
    setDraft(s, mb, !fits(s, mb))
  }
  const text = typed ?? show(value)
  const none = s.default === null ? valueText(s.name, null, s) : s.default
  // "No limit" has no unit; whether a size is typed in GB or MB is said all the same
  const unit = s.name === 'SMTP_PORT' ? null : s.kind === 'megabytes' ? (gb ? 'GB' : 'MB') : text || s.default !== null ? unitOf(s.name) : null
  return (
    <span className="nd-field inline-flex w-36 items-center gap-2" style={changed ? CHANGED : undefined}>
      <input
        aria-label={settingLabel(s.name)}
        aria-invalid={bad || undefined}
        inputMode={s.kind === 'count' ? 'numeric' : 'decimal'}
        autoComplete="off"
        value={text}
        placeholder={none}
        onChange={(e) => type(e.target.value)}
        className="w-full min-w-0 bg-transparent text-right tabular-nums outline-none"
      />
      {unit && <span className="shrink-0 text-sub">{unit}</span>}
    </span>
  )
}

/** `fill`: as wide as its form. `id` and the rest come from <Field>. */
export function Text({ s, long, placeholder, fill, ...field }: { s: ServerSettingDTO; long?: boolean; placeholder?: string; fill?: boolean; id?: string; 'aria-describedby'?: string }) {
  const { value, changed, bad } = useValue(s)
  const type = (raw: string) => setDraft(s, raw.trim() ? raw : null, !!raw.trim() && !fits(s, raw.trim()))
  const same = { 'aria-label': settingLabel(s.name), 'aria-invalid': bad || undefined, value: value ?? '', placeholder, style: changed ? CHANGED : undefined }
  return long ? (
    <textarea {...same} rows={2} onChange={(e) => type(e.target.value)} className="nd-field block w-full resize-none py-2! [field-sizing:content]" />
  ) : (
    <Input {...field} {...same} autoComplete="off" onChange={(e) => type(e.target.value)} className={fill ? '' : 'sm:w-64!'} />
  )
}

export function OnOff({ s, disabled }: { s: ServerSettingDTO; disabled?: boolean }) {
  const { value } = useValue(s)
  const [off, on] = s.options ?? ['0', '1']
  return <Toggle checked={value === on} disabled={disabled} label={settingLabel(s.name)} onChange={(v) => setDraft(s, v ? on : off)} />
}

const NONE = ''
export function Pick({ s, none }: { s: ServerSettingDTO; none?: string }) {
  const { value } = useValue(s)
  const options = (s.options ?? []).map((v) => ({ value: v, label: choiceLabel(s.name, v) }))
  return (
    <span className="flex w-full sm:w-64 [&>select]:flex-1">
      <Select value={value ?? NONE} label={settingLabel(s.name)} onChange={(v) => setDraft(s, v || null)} options={none ? [{ value: NONE, label: none }, ...options] : options} />
    </span>
  )
}

export function Meter({ ratio }: { ratio: number }) {
  const part = Math.min(1, Math.max(0, ratio))
  return (
    <div className="mt-1.5 h-1.5 max-w-xs overflow-hidden rounded-full bg-hover" aria-hidden>
      <div className={`h-full rounded-full ${part >= 0.9 ? 'bg-amber-500' : 'bg-accent'}`} style={{ width: `${part * 100}%` }} />
    </div>
  )
}

/** `block`: several lines, kept as they are, with the button under them. */
export function Code({ children, block, label }: { children: string; block?: boolean; label?: string }) {
  const t = useT()
  const [failed, setFailed] = useState('')
  const { copied, copy } = useCopy(setFailed)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code className={`nd-code min-w-0 [overflow-wrap:anywhere] ${block ? 'block basis-full whitespace-pre-wrap py-2!' : 'flex-1'}`}>{children}</code>
      <Button size="sm" icon={<CopyIcon size={13} />} onClick={() => void copy(children)}>
        {copied ? t('common.copied') : (label ?? t('common.copy'))}
      </Button>
      {failed && <span role="alert" className="basis-full text-xs text-red-600">{failed}</span>}
    </div>
  )
}

/** A row that opens downwards. */
export function Fold({ title, end, children }: { title: string; end?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div data-row={title}>
      <button type="button" className="nd-row py-1.5!" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {end && <span className="shrink-0 text-xs text-sub">{end}</span>}
        {open ? <ChevronDownIcon size={16} className="shrink-0 text-sub" /> : <ChevronRightIcon size={16} className="shrink-0 text-sub" />}
      </button>
      {open && <div id={id} className="flex flex-col gap-3 px-2 pb-4 pt-1">{children}</div>}
    </div>
  )
}

/** At the foot of the window, while something is not saved. The section keeps room for it (settings.css). */
export function Bar({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<Element | null>(null)
  useEffect(() => {
    const el = document.querySelector<HTMLElement>('.nd-set-window') ?? document.querySelector<HTMLElement>('.nd-set')
    if (!el) return
    el.dataset.bar = ''
    setHost(el)
    return () => {
      delete el.dataset.bar
    }
  }, [])
  return host && createPortal(<div className="nd-box nd-set-bar" data-testid="settings-bar">{children}</div>, host)
}
