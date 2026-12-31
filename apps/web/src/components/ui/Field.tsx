import { cloneElement, useId, useRef, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes } from 'react'
import { CalendarIcon } from '../Icons'

// Inputs (docs/UI.md): a filled face without a line; the focus ring is the only frame. Inside a form with visible
// labels wrap them in <Field>; an input that stands alone takes `aria-label`.

export function Input({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`nd-field w-full ${className}`} />
}

export function SelectInput({ className = '', children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...rest} className={`nd-field ${className}`}>
      {children}
    </select>
  )
}

/** A label over its one control, with a hint or an error under it (read together with the control). */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: ReactNode
  error?: ReactNode
  children: ReactElement<{ id?: string; 'aria-describedby'?: string }>
}) {
  const id = useId()
  const note = error ?? hint
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-sub">
        {label}
      </label>
      {cloneElement(children, { id, 'aria-describedby': note ? `${id}-note` : undefined })}
      {note && (
        <span id={`${id}-note`} role={error ? 'alert' : undefined} className={`text-xs ${error ? 'text-red-600' : 'text-sub'}`}>
          {note}
        </span>
      )}
    </div>
  )
}

/**
 * A date as words ("Today", "Friday") on a button; the platform's own picker opens from it. The native input lies
 * over the words, unseen: a finger opens it as usual, and with a keyboard its day, month and year keys still work.
 */
export function DateInput({
  value,
  onChange,
  label,
  display,
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  label: string
  /** the date in words */
  display: string
  className?: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  const id = useId()
  const open = () => {
    try {
      ref.current?.showPicker()
    } catch {
      // no showPicker, or the browser wants another gesture: the input itself still takes the keys
    }
  }
  return (
    <span className={`nd-field relative inline-flex shrink-0 items-center gap-1.5 ${className}`}>
      <CalendarIcon size={15} className="shrink-0 text-sub" />
      <span id={id} className="whitespace-nowrap">
        {display}
      </span>
      <input
        ref={ref}
        type="date"
        value={value}
        aria-label={label}
        aria-describedby={id}
        onChange={(e) => onChange(e.target.value)}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          open()
        }}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </span>
  )
}

/** One radio of a group whose choices need a line of explanation each. Put them in a <fieldset> with a <legend>. */
export function Choice({
  name,
  checked,
  onChange,
  title,
  hint,
  disabled,
  value,
}: {
  name: string
  /** what the radio stands for, where a form or a test reads it */
  value?: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
  title: ReactNode
  hint?: ReactNode
}) {
  return (
    <label className={`nd-choice ${disabled ? 'cursor-not-allowed! opacity-50' : ''}`}>
      <input type="radio" name={name} value={value} checked={checked} disabled={disabled} onChange={onChange} />
      <span className="flex min-w-0 flex-col">
        <span>{title}</span>
        {hint && <span className="text-xs leading-relaxed text-sub">{hint}</span>}
      </span>
    </label>
  )
}

/** Two to four choices side by side; the chosen one is a filled face. Arrow keys move, one tab stop. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className = '',
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  label: string
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={label}
      className={`nd-seg ${className}`}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
        if (!step) return
        e.preventDefault()
        const i = (options.findIndex((o) => o.value === value) + step + options.length) % options.length
        onChange(options[i].value)
        ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[i]?.focus()
      }}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
