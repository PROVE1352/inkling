import { createHash } from 'node:crypto'
import { parseCsv } from './csv'
import { usage } from './errors'
import type { Field } from './rowText'

/** A CSV or JSON file as rows for one database: columns matched to properties, values checked before anything is sent. */

export interface InputRow {
  /** 1-based line (CSV) or item number (JSON), for messages */
  line: number
  title: string
  properties: Record<string, unknown>
  /** Same title and values → same hash (docs/adr/2623-*). */
  hash: string
}

export interface Plan {
  rows: InputRow[]
  /** "column → property" in file order */
  mapping: string[]
  skipped: string[]
  /** Properties whose values only the server can check. */
  unchecked: string[]
}

interface Table {
  columns: string[]
  rows: { line: number; values: unknown[] }[]
  unit: 'line' | 'item'
}

export function readTable(text: string, format: 'csv' | 'tsv' | 'json'): Table {
  if (format !== 'json') {
    const all = parseCsv(text, format === 'tsv' ? '\t' : ',')
    if (!all.length) throw usage('the file has no rows')
    const [head, ...rest] = all
    const columns = head.cells.map((c) => c.trim())
    for (const r of rest) {
      if (r.cells.length > columns.length && r.cells.slice(columns.length).some((c) => c.trim())) {
        throw usage(`line ${r.line} has ${r.cells.length} cells but the header has ${columns.length}; quote cells that contain the separator`)
      }
    }
    return { columns, rows: rest.map((r) => ({ line: r.line, values: columns.map((_, i) => r.cells[i] ?? '') })), unit: 'line' }
  }
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch (err) {
    throw usage(`not valid JSON: ${(err as Error).message}`)
  }
  const list = Array.isArray(v) ? v : (v as { rows?: unknown } | null)?.rows
  if (!Array.isArray(list)) throw usage('the JSON must be a list of objects: [{"Title": "…", "Status": "…"}, …]')
  const columns: string[] = []
  const objects = list.map((o: unknown, i) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw usage(`item ${i + 1} is not an object`)
    for (const k of Object.keys(o)) if (!columns.includes(k)) columns.push(k)
    return o as Record<string, unknown>
  })
  return { columns, rows: objects.map((o, i) => ({ line: i + 1, values: columns.map((c) => (Object.hasOwn(o, c) ? o[c] : null)) })), unit: 'item' }
}

const TRUE = ['true', 'yes', 'checked', '1', 'on']
const FALSE = ['false', 'no', 'unchecked', '0', 'off']

function realDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}

/** An option by name, as the server compares it. Names are known only joined with ", ", so one that contains ", " is looked for in the joined text. */
export function hasOption(joined: string, value: string): boolean {
  return `, ${joined}, `.toLowerCase().includes(`, ${value.trim().toLowerCase()}, `)
}

/** What is wrong with a value, or null. The rules are the server's (collectionQuery/values.ts mapWrite). */
export function checkValue(f: Field, v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : v
  switch (f.type) {
    case 'text':
    case 'url':
      if (typeof v !== 'string' && typeof v !== 'number') return 'must be text'
      return String(v).length > 10_000 ? `is ${String(v).length} characters long; at most 10,000 (put long text into the row's page)` : null
    case 'number':
      return typeof s === 'number' || (typeof s === 'string' && s !== '' && Number.isFinite(Number(s))) ? null : `${JSON.stringify(v)} is not a number (no thousands separators or units)`
    case 'checkbox':
      return [...TRUE, ...FALSE].includes(String(s).toLowerCase()) ? null : `${JSON.stringify(v)} is not true or false`
    case 'date':
      return typeof s === 'string' && (realDate(s) || /^today\s*(?:[+-]\s*\d{1,5})?$/i.test(s)) ? null : `${JSON.stringify(v)} is not a date (YYYY-MM-DD)`
    case 'select':
      return typeof s === 'string' && f.options && hasOption(f.options, s) ? null : `no option ${JSON.stringify(v)}; options: ${f.options || '(none)'}`
    case 'multiSelect': {
      const items = Array.isArray(v) ? v.map(String) : String(v).split(',').map((x) => x.trim()).filter(Boolean)
      const missing = items.filter((x) => !f.options || !hasOption(f.options, x))
      return missing.length ? `no option ${missing.map((x) => JSON.stringify(x)).join(', ')}; options: ${f.options || '(none)'}` : null
    }
    default:
      return null
  }
}

const empty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0)

/** `--map "Column=Property"`; an empty property leaves the column out. */
export function parseMap(pairs: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const p of pairs) {
    const i = p.lastIndexOf('=')
    if (i < 1) throw usage(`--map takes "Column=Property" (or "Column=" to leave it out), got ${JSON.stringify(p)}`)
    out.set(p.slice(0, i).trim(), p.slice(i + 1).trim())
  }
  return out
}

const MAX_PROBLEMS = 10

export function planRows(table: Table, fields: Field[], map: Map<string, string>): Plan {
  const problems: string[] = []
  const targets: (Field | null)[] = []
  const mapping: string[] = []
  const skipped: string[] = []
  const used = new Map<string, string>()
  for (const c of map.keys()) if (!table.columns.includes(c)) problems.push(`--map: the file has no column ${JSON.stringify(c)}`)
  for (const col of table.columns) {
    const want = map.get(col) ?? col
    if (want === '') {
      targets.push(null)
      skipped.push(col || '(no name)')
      continue
    }
    const hits = want.toLowerCase() === 'title' ? fields.filter((f) => f.type === 'title') : fields.filter((f) => f.type !== 'title' && f.name.trim().toLowerCase() === want.toLowerCase())
    let f = hits[0]
    // #id names a property exactly; the server checks it
    if (!f && want.startsWith('#')) f = { name: want, type: 'relation' }
    if (!f) problems.push(`column ${JSON.stringify(col)}: no property ${JSON.stringify(want)}`)
    else if (hits.length > 1) problems.push(`column ${JSON.stringify(col)}: ${hits.length} properties have this name; use --map ${JSON.stringify(`${col}=#<id>`)} (ids: rows <database> --describe)`)
    else if (f.type === 'readonly') problems.push(`column ${JSON.stringify(col)}: the server fills in ${JSON.stringify(f.name)} by itself; leave it out with --map ${JSON.stringify(`${col}=`)}`)
    // a file belongs to a row that exists (docs/adr/2952-*)
    else if (f.type === 'files') problems.push(`column ${JSON.stringify(col)}: ${JSON.stringify(f.name)} holds files; add the rows without it (--map ${JSON.stringify(`${col}=`)}), then upload_file to a row and update_row`)
    else if (used.has(f.name)) problems.push(`columns ${JSON.stringify(used.get(f.name))} and ${JSON.stringify(col)} both go to ${JSON.stringify(f.name)}`)
    if (f) {
      used.set(f.name, col)
      mapping.push(col === f.name ? col : `${col} → ${f.name}`)
    }
    targets.push(f ?? null)
  }
  if (problems.length) {
    const names = fields.filter((f) => f.type !== 'readonly').map((f) => f.name)
    throw usage(`${problems.slice(0, MAX_PROBLEMS).join('\n')}\nProperties: ${names.join(', ')}. Match a column with --map "Column=Property", leave one out with --map "Column=". Nothing was added.`)
  }
  const rows: InputRow[] = []
  for (const r of table.rows) {
    let title = ''
    const properties: Record<string, unknown> = {}
    r.values.forEach((v, i) => {
      const f = targets[i]
      if (!f || empty(v)) return
      if (f.type === 'title') {
        if (typeof v === 'object') return void problems.push(`${table.unit} ${r.line}: the title must be text`)
        title = String(v).trim()
        if (title.length > 300) problems.push(`${table.unit} ${r.line}: the title is ${title.length} characters long; at most 300`)
        return
      }
      const bad = checkValue(f, v)
      if (bad) problems.push(`${table.unit} ${r.line}, ${f.name}: ${bad}`)
      properties[f.name] = v
    })
    if (!title && !Object.keys(properties).length) continue // an empty line at the end of a sheet
    rows.push({ line: r.line, title, properties, hash: rowHash(title, properties) })
  }
  if (problems.length) {
    const more = problems.length - MAX_PROBLEMS
    throw usage(`${problems.slice(0, MAX_PROBLEMS).join('\n')}${more > 0 ? `\n… and ${more} more` : ''}\nNothing was added.`)
  }
  if (!rows.length) throw usage('the file has no rows')
  return { rows, mapping, skipped, unchecked: [...used.keys()].filter((n) => fields.some((f) => f.name === n && (f.type === 'person' || f.type === 'relation' || f.type === 'email' || f.type === 'phone'))) }
}

export function rowHash(title: string, properties: Record<string, unknown>): string {
  const sorted = Object.keys(properties).sort().map((k) => [k, properties[k]])
  return createHash('sha256').update(JSON.stringify([title, sorted])).digest('hex').slice(0, 20)
}
