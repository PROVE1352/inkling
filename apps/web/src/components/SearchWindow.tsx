import type { InputHTMLAttributes, ReactNode, Ref } from 'react'
import { createPortal } from 'react-dom'
import { SearchIcon } from './Icons'

// The window of the search (⌘K, ⌘O) and of the commands (⌘P): the box and the rows of a menu, larger, with a filled
// field on top. The row the arrow keys are on has the face of the chosen row in the workspace menu.

export const searchRow = (on: boolean) =>
  `nd-menu-row flex min-h-8 w-full cursor-pointer items-center gap-2.5 py-1.5 text-left text-sm text-ink pointer-coarse:min-h-11 ${
    on ? 'bg-active' : 'hover:bg-hover'
  }`

/** A small grey name over rows; the room above it parts it from what comes before. */
export const searchGroup = 'flex min-h-7 items-center px-2 text-xs font-medium text-sub [&:not(:first-child)]:mt-2'

export function SearchWindow({
  boxRef,
  label,
  onClose,
  input,
  busy,
  children,
  ...rest
}: {
  boxRef: Ref<HTMLDivElement>
  label: string
  onClose: () => void
  input: InputHTMLAttributes<HTMLInputElement> & { ref: Ref<HTMLInputElement> }
  /** at the end of the field: a spinner */
  busy?: ReactNode
  /** the list; it scrolls itself */
  children: ReactNode
  'data-testid'?: string
  'data-search-mode'?: string
}) {
  return createPortal(
    <div
      className="nd-backdrop fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-2 pt-3 sm:p-4 sm:pt-[12dvh]"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault() // the browser would take the focus away again, after it went back
        onClose()
      }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        {...rest}
        className="nd-dialog nd-box flex max-h-[calc(100dvh-1.5rem)] w-full max-w-xl flex-col gap-1.5 overflow-hidden p-1.5 sm:max-h-[70dvh]"
      >
        <label className="flex min-h-11 shrink-0 cursor-text items-center gap-2.5 rounded-lg bg-hover px-3">
          <SearchIcon size={18} className="shrink-0 text-sub" />
          <input {...input} className="min-w-0 flex-1 self-stretch bg-transparent text-[0.9375rem] text-ink outline-none" />
          {busy}
        </label>
        {children}
      </div>
    </div>,
    document.body,
  )
}
