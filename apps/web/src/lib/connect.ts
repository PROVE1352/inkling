import { BOARD_DECISION_FIELD, BOARD_EVIDENCE_FIELD, FORM_LIMITS, FORM_TITLE_FIELD, formFields, formQuestionName, formValuesByName, PUBLIC_FORM_FIELD_TYPES } from '@inkling/shared'
import type { CollectionField, CollectionViewDTO, FormSettings } from '@inkling/shared'
import type { t as translate } from '../i18n'

/** What agents of a task board go by (docs/adr/3132-*): a decision, and what shows that something is done. For people of the workspace to write, not for anybody who has an address. */
const NOT_FROM_OUTSIDE = new Set<string>([BOARD_DECISION_FIELD, BOARD_EVIDENCE_FIELD])

/**
 * Another site that puts rows into a database (docs/adr/3165-*): a form view with a public link, and the two texts that make
 * the site use it. Nothing here is a new door; the address is that of the public form.
 */

export const connectionsOf = (views: CollectionViewDTO[]) => views.filter((v) => v.type === 'form' && v.config.form?.forSite)

/** What a site can fill in. */
export const connectable = (fields: CollectionField[]) => fields.filter((f) => PUBLIC_FORM_FIELD_TYPES.has(f.type) && !NOT_FROM_OUTSIDE.has(f.id))

/** Asked for unless somebody says otherwise: words, links and choices. */
export function pickedAtFirst(fields: CollectionField[]): string[] {
  const usual = new Set(['text', 'url', 'select', 'multiSelect'])
  return connectable(fields).filter((f) => usual.has(f.type)).map((f) => f.id)
}

export function connectionForm(fields: CollectionField[], picked: ReadonlySet<string>): FormSettings {
  const asked = connectable(fields).filter((f) => picked.has(f.id))
  return { forSite: true, fields: [{ fieldId: FORM_TITLE_FIELD, required: true }, ...asked.map((f) => ({ fieldId: f.id }))].slice(0, FORM_LIMITS.fields) }
}

/** Names a program could not tell apart, so the server would refuse them. */
export function sameNames(form: FormSettings, fields: CollectionField[]): string[] {
  const names = formFields(form, fields, { public: true }).map(formQuestionName)
  return [...new Set(names.filter((n) => Object.hasOwn(formValuesByName(form, fields, { [n]: '' }, { public: true }).problems, n)))]
}

/** `name`, or the first of "name 2", "name 3" … that no property has. */
export function freeName(name: string, fields: CollectionField[]): string {
  const taken = new Set(fields.map((f) => f.name.trim().toLowerCase()))
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${name} ${i}`
    if (!taken.has(n.toLowerCase())) return n
  }
}

export const connectUrl = (origin: string, token: string) => `${origin}/api/public/forms/${token}`

export interface Connection {
  url: string
  /** the database's title */
  database: string
  form: FormSettings
  fields: CollectionField[]
  /** the property the board's columns stand for: the example puts a card into the first one */
  columnsBy?: string
}

const asks = (c: Pick<Connection, 'form' | 'fields'>) => formFields(c.form, c.fields, { public: true })
const linkOf = (c: Pick<Connection, 'form' | 'fields'>) => asks(c).find((q) => q.field?.type === 'url')?.field

/** The first column of the board, when the connection may fill it in. */
function columnOf(c: Connection): { name: string; value: string } | null {
  const f = asks(c).find((q) => q.field?.type === 'select' && q.field.id === c.columnsBy)?.field
  const value = f?.options?.[0]?.name
  return f && value ? { name: f.name, value } : null
}

/** One row to try it with. */
export function trialValues(c: Connection, title: string, link: string): Record<string, unknown> {
  const url = linkOf(c)
  const column = columnOf(c)
  return { [FORM_TITLE_FIELD]: title, ...(url ? { [url.name]: link } : {}), ...(column ? { [column.name]: column.value } : {}) }
}

/** As a string in code that may end up inside a <script> of a page: a name with "</script>" in it does not end the script. */
const literal = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

/** A function to paste into a page: the title as its argument, the way back from the address bar. */
export function connectCode(c: Connection): string {
  const url = linkOf(c)
  const column = columnOf(c)
  const lines = ['title', ...(url ? [`${literal(url.name)}: location.href`] : []), ...(column ? [`${literal(column.name)}: ${literal(column.value)}`] : [])]
  return [
    'async function sendToInkling(title) {',
    `  const res = await fetch(${literal(c.url)}, {`,
    "    method: 'POST',",
    "    headers: { 'Content-Type': 'application/json' },",
    '    body: JSON.stringify({',
    '      byName: {',
    ...lines.map((l) => `        ${l},`),
    '      },',
    '    }),',
    '  })',
    '  if (!res.ok) throw new Error(`Inkling ${res.status}: ${await res.text()}`)',
    '}',
  ].join('\n')
}

/** What a person gives to the agent that works on the site. */
export function connectBrief(t: typeof translate, c: Connection): string {
  const kind = (f: CollectionField | null): string => {
    const options = (f?.options ?? []).map((o) => JSON.stringify(o.name)).join(', ')
    switch (f?.type) {
      case undefined: return t('connect.kind.title')
      case 'number': return t('connect.kind.number')
      case 'select': return t('connect.kind.select', { options })
      case 'multiSelect': return t('connect.kind.multiSelect', { options })
      case 'date': return t('connect.kind.date')
      case 'checkbox': return t('connect.kind.checkbox')
      case 'url': return t('connect.kind.url', { max: FORM_LIMITS.url })
      case 'email': return t('connect.kind.email')
      case 'phone': return t('connect.kind.phone')
      default: return t('connect.kind.text', { max: FORM_LIMITS.text })
    }
  }
  const link = linkOf(c)
  const list = (...items: string[]) => items.map((s) => `- ${s}`)
  return [
    t('connect.brief.task', { database: JSON.stringify(c.database) }),
    '',
    `POST ${c.url}`,
    t('connect.brief.how'),
    '',
    t('connect.brief.properties'),
    ...list(...asks(c).map((q) => `${JSON.stringify(formQuestionName(q))}${q.required ? ` (${t('connect.brief.required')})` : ''}: ${kind(q.field)}`)),
    '',
    ...(link ? [t('connect.brief.link', { name: JSON.stringify(link.name) }), ''] : []),
    t('connect.brief.example'),
    connectCode(c),
    '',
    t('connect.brief.answers'),
    ...list(t('connect.brief.ok'), t('connect.brief.invalid'), t('connect.brief.closed'), t('connect.brief.tooLarge', { kb: FORM_LIMITS.bodyBytes / 1024 }), t('connect.brief.tooMany'), t('connect.brief.keep')),
    '',
    t('connect.brief.limits', { minute: FORM_LIMITS.perAddressMinute, hour: FORM_LIMITS.perFormHour, kb: FORM_LIMITS.bodyBytes / 1024 }),
    t('connect.brief.open'),
  ].join('\n')
}
