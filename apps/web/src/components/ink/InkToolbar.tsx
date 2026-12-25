import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isDarkInk } from '../../lib/inkColor'
import { useT, type TKey } from '../../i18n'
import { EraserIcon, HighlighterIcon, PenIcon, TrashIcon, UndoIcon } from '../Icons'

// Ink toolbar — fixed at the bottom of the screen (within reach on a tablet).
// It floats over the body, so it is portaled to body to avoid being clipped by the scroll
// container's overflow. On a phone it is two rows (docs/adr/2920-*): tools and Done, then colours and widths.

export type InkToolChoice = 'pen' | 'highlighter' | 'eraser'

export interface InkSettings {
  tool: InkToolChoice
  color: string
  /** Pen width (px, in INK_CANVAS_WIDTH coordinates). The highlighter draws at 5× this value. */
  size: number
}

const COLORS = ['#ef4444', '#2563eb', '#111827', '#16a34a', '#eab308']
const COLOR_NAMES: Record<string, TKey> = {
  '#ef4444': 'ink.colorRed',
  '#2563eb': 'ink.colorBlue',
  '#111827': 'ink.colorBlack',
  '#16a34a': 'ink.colorGreen',
  '#eab308': 'ink.colorYellow',
}
// `label` values are i18n keys, translated at render time.
const SIZES: { label: TKey; value: number }[] = [
  { label: 'ink.sizeThin', value: 2 },
  { label: 'ink.sizeMedium', value: 3.5 },
  { label: 'ink.sizeThick', value: 6 },
]

const TOOLS: { key: InkToolChoice; label: TKey; Icon: typeof PenIcon }[] = [
  { key: 'pen', label: 'ink.pen', Icon: PenIcon },
  { key: 'highlighter', label: 'ink.highlighter', Icon: HighlighterIcon },
  { key: 'eraser', label: 'ink.eraser', Icon: EraserIcon },
]

export function InkToolbar({
  settings,
  onChange,
  onUndo,
  onClear,
  onClose,
  saving,
  strokeCount,
  notice,
}: {
  settings: InkSettings
  onChange: (next: InkSettings) => void
  onUndo: () => void
  onClear: () => void
  onClose: () => void
  saving: boolean
  strokeCount: number
  /** shown above the tools for as long as it is given (the pen is waiting for something) */
  notice?: ReactNode
}) {
  const tr = useT()
  // "Clear" takes two presses (docs/adr/1340-*): the first arms it for a few seconds, the second clears.
  const [clearArmed, setClearArmed] = useState(false)
  useEffect(() => {
    if (!clearArmed) return
    const id = window.setTimeout(() => setClearArmed(false), 3000)
    return () => window.clearTimeout(id)
  }, [clearArmed])
  const chip = (active: boolean) =>
    `flex h-8 min-w-8 shrink-0 items-center justify-center whitespace-nowrap rounded-md px-2 text-sm transition duration-150 active:scale-[.98] pointer-coarse:h-11 pointer-coarse:min-w-11 max-sm:px-1.5 ${
      active ? 'bg-accent-soft text-accent' : 'text-sub hover:bg-hover hover:text-ink'
    }`
  const divider = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line max-sm:hidden" />

  return createPortal(
    <div
      role="toolbar"
      aria-label={tr('page.penMode')}
      data-testid="ink-toolbar"
      // --nd-foot: the server line at the foot of the screen (AdminStatusBanner), which this must not cover
      className="fixed bottom-[calc(1rem+var(--nd-foot,0px)+env(safe-area-inset-bottom))] left-1/2 z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-line bg-pop px-1.5 py-1 shadow-lg max-sm:bottom-[calc(0.5rem+var(--nd-foot,0px)+env(safe-area-inset-bottom))] max-sm:w-[calc(100vw-1rem)] max-sm:flex-wrap"
      // Keep pen input from leaking into the body while a tool is pressed.
      onPointerDown={(e) => e.stopPropagation()}
    >
      {notice && (
        <div
          role="alert"
          data-testid="ink-notice"
          className="absolute bottom-full left-1/2 mb-2 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-line bg-app px-3 py-2 text-sm text-ink shadow-lg"
        >
          {notice}
        </div>
      )}
      {TOOLS.map(({ key, label, Icon }) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange({ ...settings, tool: key })}
          aria-pressed={settings.tool === key}
          aria-label={tr(label)}
          title={tr(label)}
          className={chip(settings.tool === key)}
        >
          <Icon size={18} />
        </button>
      ))}

      {/* phone: the second row starts here */}
      <span aria-hidden className="order-2 h-0 w-full sm:hidden" />
      {divider}

      {COLORS.map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => onChange({ ...settings, color: c })}
          aria-label={tr('ink.color', { color: tr(COLOR_NAMES[c]) })}
          title={isDarkInk(c) ? tr('ink.colorBlackHint') : tr(COLOR_NAMES[c])}
          aria-pressed={settings.color === c}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition duration-150 active:scale-95 pointer-coarse:h-11 pointer-coarse:w-9 max-sm:order-3"
        >
          <span
            className={`h-5 w-5 rounded-full border border-black/10 dark:border-white/25 ${
              settings.color === c ? 'ring-2 ring-accent ring-offset-2 ring-offset-pop' : ''
            }`}
            data-ink-black={isDarkInk(c) || undefined}
            style={{ background: c }}
          />
        </button>
      ))}

      {divider}

      {SIZES.map((s) => (
        <button
          key={s.value}
          type="button"
          onClick={() => onChange({ ...settings, size: s.value })}
          aria-pressed={settings.size === s.value}
          aria-label={tr(s.label)}
          title={tr(s.label)}
          className={`${chip(settings.size === s.value)} max-sm:order-3 max-sm:min-w-9!`}
        >
          <span
            aria-hidden
            className="block rounded-full bg-current"
            style={{ width: 4 + s.value * 1.6, height: 4 + s.value * 1.6 }}
          />
        </button>
      ))}

      {divider}

      <button type="button" onClick={onUndo} aria-label={tr('ink.undo')} title={tr('ink.undo')} className={chip(false)}>
        <UndoIcon size={18} />
      </button>
      <button
        type="button"
        onClick={() => {
          if (!clearArmed) {
            setClearArmed(true)
            return
          }
          setClearArmed(false)
          onClear()
        }}
        aria-label={clearArmed ? undefined : tr('ink.clearTitle')}
        title={tr('ink.clearTitle')}
        disabled={strokeCount === 0}
        aria-pressed={clearArmed}
        className={`${clearArmed ? `${chip(false)} bg-red-600! text-white!` : chip(false)} disabled:opacity-40`}
      >
        {clearArmed ? tr('ink.clearConfirm') : <TrashIcon size={18} />}
      </button>

      {divider}

      <span className="whitespace-nowrap px-1 text-xs text-sub tabular-nums max-sm:order-3 max-sm:ml-auto" aria-live="polite">
        {saving ? tr('common.saving') : tr('ink.strokes', { count: strokeCount })}
      </span>
      <button type="button" onClick={onClose} title={tr('ink.exitTitle')} className={`${chip(false)} font-medium text-ink! max-sm:ml-auto max-sm:px-2.5`}>
        {tr('common.done')}
      </button>
    </div>,
    document.body,
  )
}
