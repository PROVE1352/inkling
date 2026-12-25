// The new-database start screen's reading of what was typed or pasted (docs/adr/2671-*, 2672-*): a sheet copied
// from Excel (tabs), CSV, a list with one item per line, or only column names. Pure functions: the screen
// (components/newDatabase/) draws the plan and creates exactly it.
//
// One rule above the others: no pasted value is lost or changed without a word. A type is guessed only when
// every value of the column survives it, and a type picked by hand that some value does not fit stops the
// creation with the value named (`problems`), instead of leaving the cell empty.
import type { CollectionField, SelectOption } from '@inkling/shared'
import { detectDelimiter, IMPORT_MAX_COLS, inferColumnType, parseCsv, toCheck, toDate, toNumber, xTicksIn } from '@inkling/shared'
import { OPTION_COLORS } from './optionColors'

// moved to packages/shared (cellValues.ts): a type change on the server reads values the same way
export { toDate, toNumber }

/** Types the start screen offers, in menu order. */
export const START_TYPES = ['text', 'number', 'date', 'select', 'checkbox', 'person', 'votes', 'url'] as const
export type StartType = (typeof START_TYPES)[number]

/** Rows of one paste: ten requests of rows/many (30 a minute). Files take up to IMPORT_MAX_ROWS. */
export const PASTE_MAX_ROWS = 2000
const TITLE_MAX = 300
const TEXT_MAX = 10_000
const NAME_MAX = 60
const OPTIONS_MAX = 50
const OPTION_NAME_MAX = 60

// ---------------------------------------------------------------------------
// A type from a column's name
// ---------------------------------------------------------------------------

// The word that ends last in the name decides, the longer one of two ("완료 날짜" and "completion date" are dates, "담당 부서" is a
// team, "참석 인원" a number): both languages put the noun that says what it is at the end. Text words are
// listed too, so that "일정 메모" stays text.
const NAME_WORDS: [StartType, RegExp][] = [
  // words in 일 that are not days, before the rule for those that are (납부일, 시작일)
  ['select', /요일/g],
  ['text', /메일|파일|과일/g],
  ['date', /날짜|일정|일시|마감|기한|[가-힣]일(?=$|[\s(/])|\b(?:date|day|deadline|due|birthday|when)\b/g],
  ['number', /금액|가격|수량|점수|개수|회비|비용|나이|단가|합계|총액|인원|예산|\b(?:amount|price|cost|quantity|qty|count|score|total|fee|age|budget)\b/g],
  ['checkbox', /완료|확인|참석|납부|읽음|여부|\b(?:done|completed?|paid|attended|attending|read|checked|confirmed|approved)\b/g],
  ['select', /상태|분류|종류|구분|소속|학과|부서|\b(?:status|type|category|stage|priority|team|department|group)\b/g],
  ['votes', /투표(?=$|[\s(])|\bvotes?\b/g],
  ['person', /담당자?|작성자|참석자|책임자|\b(?:owner|assignee|author)\b/g],
  ['url', /링크|홈페이지|웹\s?사이트|\b(?:link|url|website)\b/g],
  ['text', /메모|비고|내용|설명|이름|제목|연락처|전화번호|번호|\b(?:notes?|memo|comments?|description|name|title|phone|number|address)\b/g],
]

export function guessTypeByName(name: string): StartType {
  const s = name.trim().toLowerCase()
  let best: { type: StartType; end: number; length: number } | null = null
  for (const [type, re] of NAME_WORDS) {
    for (const m of s.matchAll(re)) {
      const end = m.index + m[0].length
      if (!best || end > best.end || (end === best.end && m[0].length > best.length)) best = { type, end, length: m[0].length }
    }
  }
  return best?.type ?? 'text'
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

const MARK = /^([₩$€£¥])|(원|개|점)$/
/** The currency sign or unit written with a number ('' = none). */
const markOf = (s: string): string => {
  const m = MARK.exec(s.trim())
  return m?.[1] ?? m?.[2] ?? ''
}

/** "2026.10" is a month, and as a number it would become 2026.1. */
const looksLikeMonth = (s: string) => /^(19|20)\d\d\.(0[1-9]|1[0-2])$/.test(s.trim())

export function guessType(values: string[], name: string, korean = false): StartType {
  const v = values.map((x) => x.trim()).filter(Boolean)
  if (!v.length) return guessTypeByName(name)
  if (v.every((x) => /^https?:\/\/\S+$/i.test(x))) return 'url'
  if (v.every((x) => toCheck(x, xTicksIn(v, korean)) !== null)) return 'checkbox'
  if (v.every((x) => toDate(x) !== null)) return 'date'
  if (v.every((x) => toNumber(x) !== null && !x.endsWith('%') && !looksLikeMonth(x))) {
    if (new Set(v.map(markOf).filter(Boolean)).size <= 1) return 'number'
  }
  return inferColumnType(v) === 'select' ? 'select' : 'text'
}

// ---------------------------------------------------------------------------
// Reading the text
// ---------------------------------------------------------------------------

export interface StartColumn {
  name: string
  type: StartType
  /** select: the options to start with (a use's); a pasted column's options come from its values */
  options?: SelectOption[]
}

export interface StartTable {
  /** names: only column names; items: one item per line; sheet: rows and columns; use: a ready-made table */
  kind: 'names' | 'items' | 'sheet' | 'use'
  /** The first one is the rows' title. */
  columns: StartColumn[]
  rows: string[][]
  /** The first line is taken as column names; null when that is not a question (names typed in one line). */
  header: boolean | null
  tooMany?: 'rows' | 'columns'
}

/** Every quoted cell opens at its start and closes at its end. Otherwise the quotes are part of the text. */
function wellQuoted(text: string, delimiter: string): boolean {
  let start = true
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' && start) {
      for (i++; i < text.length; i++) {
        if (text[i] !== '"') continue
        if (text[i + 1] === '"') i++
        else break
      }
      const next = text[i + 1]
      if (i >= text.length || (next !== undefined && next !== delimiter && next !== '\n' && next !== '\r')) return false
      start = false
      continue
    }
    start = ch === delimiter || ch === '\n' || ch === '\r'
  }
  return true
}

function cells(text: string, delimiter: string): string[][] {
  const max = PASTE_MAX_ROWS + 2
  // ", " after a comma: a quote that follows it still opens a cell
  const t = delimiter === '\t' ? text : text.replace(/([,;]) +"(?!")/g, '$1"')
  const rows = wellQuoted(t, delimiter) ? parseCsv(t, { delimiter, maxRows: max }).rows : text.split(/\r\n|\n|\r/, max * 2).map((l) => l.split(delimiter))
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean))
}

/**
 * The first line reads like column names: none of its cells is a value like those below, and in a table they are
 * all different.
 */
export function guessHeader(grid: string[][]): boolean {
  const first = grid[0].filter(Boolean)
  if (!first.length || (grid.length > 1 && new Set(first.map((c) => c.toLowerCase())).size !== first.length)) return false
  return grid[0].every((c, i) => {
    if (c.length > NAME_MAX) return false
    // a year over a column of something else is a name ("2025 | 2026" above amounts)
    if (/^(19|20)\d\d$/.test(c)) return !grid.slice(1).every((r) => !r[i] || /^(19|20)\d\d$/.test(r[i]))
    if (/^no$/i.test(c)) return true // "No", the column that counts
    return !c || (toNumber(c) === null && toDate(c) === null && toCheck(c, true) === null && !/^https?:\/\//i.test(c))
  })
}

export interface ReadOptions {
  /** The person's own answer to "the first line is column names"; undefined = guess. */
  header?: boolean
  korean?: boolean
  /** Name of the title column of a list ("Name"). */
  titleName: string
  /** Name of a column without one: "Column 3". */
  columnName: (n: number) => string
}

export function readStartText(text: string, opts: ReadOptions): StartTable | null {
  const t = text.replace(/^\ufeff/, '').replace(/^(?:[ \t]*(?:\r\n|\n|\r))+/, '').trimEnd()
  if (!t.trim()) return null
  const oneLine = !/[\r\n]/.test(t)
  const delimiter = t.includes('\t') ? '\t' : detectDelimiter(t)
  let grid = cells(t, delimiter)
  if (!grid.length) return null
  // a list: most lines have one cell (a comma in one of them belongs to its text)
  if (!oneLine && delimiter !== '\t' && grid.filter((r) => r.length > 1).length * 2 <= grid.length) grid = cells(t, '\t')
  const list = !oneLine && grid.every((r) => r.length === 1)
  if (list) grid = grid.map(([c]) => [c.replace(/^(?:[-*]\s+|•\s*|\d+[.)]\s+)/, '')]).filter(([c]) => c)
  if (!grid.length) return null

  // one line is names as typed ("이름, 날짜, 금액"), unless its cells are values: then it is a copied row
  const guess = !list && guessHeader(grid)
  const asNames = opts.header ?? guess
  const header = oneLine && guess && delimiter !== '\t' ? null : asNames
  const names = asNames || header === null ? grid[0] : null
  let rows = names ? grid.slice(1) : grid
  const width = grid.reduce((m, r) => Math.max(m, r.length), 0)
  // an unnamed column without a value: the empty columns of a wide selection
  const keep = Array.from({ length: width }, (_, i) => i).filter((i) => names?.[i] || rows.some((r) => r[i]))
  const tooMany = rows.length > PASTE_MAX_ROWS ? 'rows' : keep.length > IMPORT_MAX_COLS ? 'columns' : undefined
  if (tooMany) {
    rows = rows.slice(0, 20)
    keep.length = Math.min(keep.length, IMPORT_MAX_COLS)
  }
  rows = rows.map((r) => keep.map((i) => r[i] ?? ''))

  const used = new Set<string>()
  const columns = keep.map((at, i): StartColumn => {
    const base = (names?.[at] ?? '').replace(/\s+/g, ' ').slice(0, NAME_MAX).trim() || (i === 0 ? opts.titleName : opts.columnName(i + 1))
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, NAME_MAX - 4)} ${n}`
    used.add(name.toLowerCase())
    return { name, type: i === 0 ? 'text' : guessType(rows.map((r) => r[i]), names?.[at] ?? '', opts.korean) }
  })
  return { kind: list ? 'items' : rows.length ? 'sheet' : 'names', columns, rows, header, ...(tooMany ? { tooMany } : {}) }
}

// ---------------------------------------------------------------------------
// The database to create
// ---------------------------------------------------------------------------

export type StartProblem =
  | { why: 'rows' }
  | { why: 'columns' }
  /** a cell that the type cannot hold; row is 1-based */
  | { why: 'misfit'; column: number; count: number; value: string; row: number }
  | { why: 'options'; column: number }
  | { why: 'long'; column: number; row: number; max: number }

export interface StartPlan {
  fields: CollectionField[]
  rows: { title: string; props: Record<string, unknown> }[]
  problems: StartProblem[]
}

export interface PlanOptions {
  korean?: boolean
  /** A member's id for a name or address, null = nobody. */
  person: (name: string) => string | null
  newId?: () => string
}

const shortId = () => crypto.randomUUID().slice(0, 8)

/** The properties and rows of a table. `rows` holds every value of the paste, or `problems` says which one it cannot. */
export function planStart(table: StartTable, opts: PlanOptions): StartPlan {
  const newId = opts.newId ?? shortId
  const problems: StartProblem[] = table.tooMany ? [{ why: table.tooMany }] : []
  const rows: StartPlan['rows'] = table.rows.map((r, i) => {
    const title = (r[0] ?? '').replace(/\s*[\r\n]+\s*/g, ' ')
    if (title.length > TITLE_MAX && !problems.some((p) => p.why === 'long')) problems.push({ why: 'long', column: 0, row: i + 1, max: TITLE_MAX })
    return { title, props: {} }
  })
  const fields = table.columns.slice(1).map((c, k): CollectionField => {
    const column = k + 1
    const values = table.rows.map((r) => r[column] ?? '')
    const field: CollectionField = { id: newId(), name: c.name, type: c.type }
    if (c.type === 'select') {
      field.options = [...(c.options ?? [])]
      const names = [...new Set(values.filter(Boolean))]
      if (names.length > OPTIONS_MAX || names.some((n) => n.length > OPTION_NAME_MAX)) problems.push({ why: 'options', column })
      else for (const name of names) {
        if (!field.options.some((o) => o.name === name)) field.options.push({ id: newId(), name, color: OPTION_COLORS[field.options.length % OPTION_COLORS.length] })
      }
    }
    const xTicks = xTicksIn(values, !!opts.korean)
    const read = (v: string): unknown => {
      switch (c.type) {
        case 'number':
          return toNumber(v)
        case 'date':
          return toDate(v)
        case 'checkbox':
          return toCheck(v, xTicks)
        case 'select':
          return field.options?.find((o) => o.name === v)?.id ?? null
        case 'person':
          return opts.person(v)
        case 'votes':
          return null // nobody votes by pasting (docs/adr/2901-*)
        default:
          return v
      }
    }
    let bad: { count: number; value: string; row: number } | null = null
    let long = -1
    values.forEach((v, i) => {
      if (!v) return
      if (v.length > TEXT_MAX && long < 0) long = i
      const value = read(v)
      if (value !== null) rows[i].props[field.id] = value
      else if (bad) bad.count++
      else bad = { count: 1, value: v, row: i + 1 }
    })
    if (long >= 0) problems.push({ why: 'long', column, row: long + 1, max: TEXT_MAX })
    else if (bad && !problems.some((p) => p.why === 'options' && p.column === column)) problems.push({ why: 'misfit', column, ...(bad as { count: number; value: string; row: number }) })
    return field
  })
  return { fields, rows, problems }
}
