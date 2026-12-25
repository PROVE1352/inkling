import type { FieldChangesDTO, FieldType } from '@inkling/shared'
import { useT } from '../../i18n'
import { FIELD_TYPE_LABEL } from './strings'

const NAMES = 5

/**
 * Under a property whose type changed or whose options went: what its cells will say, before it is saved
 * (docs/adr/2730-*).
 */
export function FieldChangeNote({ fieldId, check, onKeep }: { fieldId: string; check: FieldChangesDTO | undefined; onKeep: () => void }) {
  const t = useT()
  const c = check?.changes.find((x) => x.fieldId === fieldId)
  const gone = check?.removedOptions.find((x) => x.fieldId === fieldId)
  const list = (names: string[]) => {
    const shown = names.slice(0, NAMES).join(', ')
    return names.length > NAMES ? t('fields.moreNames', { names: shown, more: names.length - NAMES }) : shown
  }
  const type = (x: FieldType) => FIELD_TYPE_LABEL[x]
  const lines: string[] = []
  if (c?.newOptions.length) lines.push(t('fields.madeOptions', { count: c.newOptions.length, names: list(c.newOptions) }))
  if (c?.computed) lines.push(t('fields.wasComputed', { from: type(c.from) }))
  if (c?.misfits) {
    const values = c.examples.map((e) => `“${e}”`).join(', ') + (c.misfits > c.examples.length ? ' …' : '')
    lines.push(t('fields.misfit', { count: c.misfits, total: c.values, from: type(c.from), to: type(c.to), values }))
  }
  if (gone) lines.push(t('fields.removedOptions', { count: gone.rows, names: list(gone.options.map((o) => `“${o}”`)) }))
  if (!lines.length) return null
  return (
    <div role="status" className="mt-1.5 flex flex-col items-start gap-1.5 rounded-md bg-side px-2.5 py-2 text-[13px] leading-relaxed text-ink">
      {lines.map((l) => (
        <p key={l} className="[overflow-wrap:anywhere]">
          {l}
        </p>
      ))}
      {c && (c.misfits > 0 || c.computed) && (
        <button type="button" onClick={onKeep} className="rounded-md border border-line bg-app px-2.5 py-1 text-[13px] text-ink hover:bg-hover max-sm:py-2">
          {t('fields.keepType', { from: type(c.from) })}
        </button>
      )}
    </div>
  )
}
