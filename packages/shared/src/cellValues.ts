/**
 * What a written value is as a number, a date or a yes/no (docs/adr/2672-*, 2730-*): the one reading behind the
 * new-database start screen and a property whose type changes. A value is read only when the result still
 * says what the text did; null otherwise, and the caller says so.
 *
 * This file must not import values from './index' (index re-exports it); type imports are fine.
 */
import { z } from 'zod'
import { parseDate, parseNumber } from './csv'
import type { FieldType } from './index'

/** A number that still says everything the text did: "007", "+82 10…" and 17 digits are not numbers here. */
export function toNumber(s: string): number | null {
  const t = s.trim().replace(/\s?(원|개|점)$/, '')
  const bare = t.replace(/^[₩$€£¥]\s?/, '')
  if (/^\+|^-?0\d/.test(bare) || /[eE]/.test(bare) || bare.replace(/\D/g, '').length > 15) return null
  return parseNumber(t)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * A date without a time as YYYY-MM-DD: the spellings of parseDate, "2026. 12. 20.", "2026년 12월 20일" and a
 * weekday after them. "12월 20일" is the one nearest to `today`; the preview shows the year. A value with a time of
 * day is no date here (the time would be lost), except midnight, which Excel writes after plain dates.
 */
export function toDate(s: string, today: Date = new Date()): string | null {
  const t = s
    .trim()
    .replace(/\s*\([월화수목금토일]\)$/, '')
    .replace(/\s0?0:00(:00)?$/, '')
    .replace(/\s*([./-])\s*/g, '$1')
  const md = /^(?:(\d{4})년\s?)?(\d{1,2})월\s?(\d{1,2})일$/.exec(t)
  if (!md) return /[ T]/.test(t) ? null : parseDate(t)
  const day = (y: number) => parseDate(`${y}-${pad2(Number(md[2]))}-${pad2(Number(md[3]))}`)
  if (md[1]) return day(Number(md[1]))
  const now = today.getTime()
  const year = today.getFullYear()
  return (
    [year - 1, year, year + 1]
      .map(day)
      .filter((d) => d !== null)
      .sort((a, b) => Math.abs(Date.parse(a) - now) - Math.abs(Date.parse(b) - now))[0] ?? null
  )
}

const YES = /^(o|예|네|y|yes|true|✓|✔|☑|✅)$/i
const NO = /^(x|아니오|아니요|n|no|false|☐|⬜|✗)$/i

/**
 * Yes or no. A lone "x" is a tick in English sheets and "no" in Korean ones: it is a tick only when the column
 * has no "o" and `xTicks` says so.
 */
export const toCheck = (s: string, xTicks: boolean): boolean | null => {
  const t = s.trim()
  if (/^x$/i.test(t)) return xTicks
  return YES.test(t) ? true : NO.test(t) ? false : null
}
export const xTicksIn = (values: string[], korean: boolean) => !korean && !values.some((v) => /^(o|no?|false)$/i.test(v.trim()))

// ---------------------------------------------------------------------------
// A property whose type changes (docs/adr/2730-*)
// ---------------------------------------------------------------------------

/** Key next to a cell with the value its property's last type change could not write in full. Server only. */
export const WAS_PROP_PREFIX = 'was:'
export function wasPropKey(fieldId: string): string {
  return `${WAS_PROP_PREFIX}${fieldId}`
}

/** What a type change does to the cells of one property. Counts and examples: rows the caller can see. */
export interface FieldTypeChangeDTO {
  fieldId: string
  name: string
  from: FieldType
  to: FieldType
  /** cells that say something now */
  values: number
  /** of those, the ones the new type cannot hold: blank until the property gets its old type back */
  misfits: number
  /** up to three different ones, shortened */
  examples: string[]
  /** select / multiSelect: options made from the values, by name */
  newOptions: string[]
  /** the values were calculated and never stored: the cells start empty */
  computed?: true
}

/** POST /pages/:id/collection/fields/check: what PUT …/collection/fields with this list would do to the cells. */
export interface FieldChangesDTO {
  changes: FieldTypeChangeDTO[]
  /** options that go while rows still hold them */
  removedOptions: { fieldId: string; name: string; options: string[]; rows: number }[]
}

/** The part of a property list the check reads. */
export const fieldsCheckSchema = z.object({
  fields: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        type: z.string().max(40),
        options: z.array(z.object({ id: z.string().max(40), name: z.string().max(200), color: z.string().max(20) })).max(50).optional(),
      }),
    )
    .max(200),
})
