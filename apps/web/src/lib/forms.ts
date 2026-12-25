/**
 * Form views on the web (docs/adr/1820-*): the questions a form shows, for members (from the view's
 * settings and the collection's fields) and for visitors (from the public form DTO), and the check
 * before sending. The check is the shared `formSubmissionProps`, the one the server runs again.
 */
import { t } from '../i18n'
import { FORM_TITLE_FIELD, formFields, formSubmissionProps } from '@inkling/shared'
import type { CollectionField, FieldType, FormProblem, FormSettings, PublicFormDTO, SelectOption } from '@inkling/shared'

export interface FormQuestion {
  key: string
  name: string
  type: FieldType | 'title'
  required: boolean
  description: string
  options?: Pick<SelectOption, 'id' | 'name' | 'color'>[]
}

/** The questions of a member form, in order. `titleName` labels the row title question. */
export function memberQuestions(settings: FormSettings | undefined, fields: CollectionField[], titleName: string): FormQuestion[] {
  return formFields(settings, fields, { public: false }).map((q) => ({
    key: q.fieldId,
    name: q.field ? q.field.name : titleName,
    type: q.field ? q.field.type : 'title',
    required: q.required,
    description: q.description,
    ...(q.field?.options ? { options: q.field.options } : {}),
  }))
}

/** Field list and settings rebuilt from a public form (to run the shared check in the browser). */
export function publicFormModel(dto: PublicFormDTO): { settings: FormSettings; fields: CollectionField[] } {
  const fields: CollectionField[] = []
  for (const q of dto.fields) {
    if (q.type === 'title') continue
    fields.push({ id: q.key, name: q.name, type: q.type, ...(q.options ? { options: q.options } : {}) })
  }
  return {
    settings: { fields: dto.fields.map((q) => ({ fieldId: q.key, required: q.required })) },
    fields,
  }
}

export function publicQuestions(dto: PublicFormDTO): FormQuestion[] {
  return dto.fields.map((q) => ({
    key: q.key,
    // the title has no name of its own: the reader's word for it, as in the head of a table
    name: q.type === 'title' ? t('table.title') : q.name,
    type: q.type,
    required: q.required,
    description: q.description,
    ...(q.options ? { options: q.options } : {}),
  }))
}

/** Problems before sending (the server decides again); empty = ready to send. */
export function formProblems(
  settings: FormSettings | undefined,
  fields: CollectionField[],
  values: Record<string, unknown>,
  isPublic: boolean,
): Record<string, FormProblem> {
  return formSubmissionProps(settings, fields, values, { public: isPublic }).problems
}

/** Questions the editor can still add: the title and eligible properties not asked yet. */
export function addableQuestions(settings: FormSettings | undefined, fields: CollectionField[], eligible: (t: FieldType) => boolean): string[] {
  const asked = new Set((settings?.fields ?? []).map((q) => q.fieldId))
  const out: string[] = []
  if (!asked.has(FORM_TITLE_FIELD)) out.push(FORM_TITLE_FIELD)
  for (const f of fields) if (eligible(f.type) && !asked.has(f.id)) out.push(f.id)
  return out
}

/** Move question `i` up (-1) or down (+1); out-of-range moves leave the list as it is. */
export function moveQuestion(settings: FormSettings, i: number, dir: -1 | 1): FormSettings {
  const j = i + dir
  if (j < 0 || j >= settings.fields.length) return settings
  const next = [...settings.fields]
  ;[next[i], next[j]] = [next[j], next[i]]
  return { ...settings, fields: next }
}

/**
 * A closing date as the two inputs of the form editor show it, in the editor's time zone, and back.
 * The minute picked is still open: 23:59 closes the form at midnight (docs/adr/2811-*).
 */
export function deadlineParts(iso: string | undefined): { date: string; time: string } {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return { date: '', time: '23:59' }
  const p = (n: number) => String(n).padStart(2, '0')
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` }
}

/** null while the date is not a whole one yet (a year being typed passes through 0002, 0020, …). */
export function deadlineIso(date: string, time: string): string | null {
  const m = /^(\d{4})-\d{2}-\d{2}$/.exec(date)
  if (!m || Number(m[1]) < 2000) return null
  const d = new Date(`${date}T${/^\d{2}:\d{2}$/.test(time) ? time : '23:59'}:59.999`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** The closing date in the reader's language and time zone, with the zone named: visitors may be anywhere. */
export function deadlineText(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
}
