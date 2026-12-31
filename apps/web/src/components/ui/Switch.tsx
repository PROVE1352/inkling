/** On or off, at once (docs/UI.md). A choice that waits for a button is a checkbox instead. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`nd-tap relative inline-flex h-[1.375rem] w-[2.375rem] shrink-0 items-center rounded-full transition-colors duration-150 disabled:opacity-50 ${
        checked ? 'bg-accent-fill' : 'bg-[color-mix(in_srgb,var(--color-sub)_45%,transparent)]'
      }`}
    >
      <span
        className={`inline-block size-[1.125rem] rounded-full bg-white shadow transition-transform duration-150 ${
          checked ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}
