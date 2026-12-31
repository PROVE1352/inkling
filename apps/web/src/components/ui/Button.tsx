import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Spinner } from '../Spinner'

// Buttons (docs/UI.md). One `primary` per screen or dialog at most; what repeats in every row is `quiet` or an
// IconButton; `danger` opens a step that destroys something, `dangerFill` is the last press of that step.

export type ButtonVariant = 'primary' | 'default' | 'quiet' | 'danger' | 'dangerFill'
export type ButtonSize = 'md' | 'sm'

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'nd-btn-primary',
  default: '',
  quiet: 'nd-btn-quiet',
  danger: 'nd-btn-danger',
  dangerFill: 'nd-btn-danger-fill',
}

/** The same look for an `<a>` or a `<Link>`. */
export function buttonClass(variant: ButtonVariant = 'default', size: ButtonSize = 'md'): string {
  return `nd-btn ${size === 'sm' ? 'nd-btn-sm nd-tap' : ''} ${VARIANT[variant]}`
}

export function Button({
  variant,
  size,
  busy = false,
  icon,
  className = '',
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Working: a spinner instead of the icon, and it cannot be pressed again. */
  busy?: boolean
  icon?: ReactNode
}) {
  const onFill = variant === 'primary' || variant === 'dangerFill'
  return (
    <button {...rest} type={type} disabled={disabled || busy} className={`${buttonClass(variant, size)} ${className}`}>
      {busy ? <Spinner size={14} className={onFill ? 'border-white/40 border-t-white' : undefined} /> : icon}
      {children}
    </button>
  )
}

/** An icon alone. `label` is read aloud and shown as the tooltip. */
export function IconButton({
  label,
  className = '',
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & { label: string }) {
  return (
    <button type="button" title={label} {...rest} aria-label={label} className={`nd-icon-btn nd-tap ${className}`}>
      {children}
    </button>
  )
}
