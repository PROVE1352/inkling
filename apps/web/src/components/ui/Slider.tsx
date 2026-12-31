import type { InputHTMLAttributes } from 'react'

/** A range in the look of the switch: a thin line, filled up to a round white knob (`.nd-slider`, index.css). */
export function Slider({
  value,
  min,
  max,
  onChange,
  className = '',
  ...rest
}: { value: number; min: number; max: number; onChange: (v: number) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'min' | 'max' | 'onChange'>) {
  const at = max > min ? ((Math.min(max, Math.max(min, value)) - min) / (max - min)) * 100 : 0
  return (
    <input
      {...rest}
      type="range"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={`nd-slider ${className}`}
      style={{ '--nd-at': `${at}%` } as React.CSSProperties}
    />
  )
}
