/**
 * Reading query_rows' text (apps/server/src/mcpTools/collectionTools.ts) back into values: MCP has no
 * other form of it. Everything here fails loudly when the text is not what it expects.
 */
import { CliError, EXIT } from './errors'

const changed = (what: string) => new CliError(EXIT.FAILED, `cannot read the server's answer (${what}); this inklingctl may be too old for it. The plain output (without --csv/--json) still works`)

export interface RowPage {
  collectionId: string
  /** The `<untrusted_content …>` line as the server wrote it. */
  mark: string
  columns: string[]
  rows: { id: string; version: string; cells: string[] }[]
  next: string | null
  /** Rows that match on all pages (servers since 0.29). */
  total?: number
  /** Lines around the block that are not about paging (instructions that apply, statuses). */
  notes: string[]
}

const split = (line: string) => line.split(' | ').map((c) => c.replace(/\\\|/g, '|'))

export function parseRowPage(text: string): RowPage {
  const m = /^(<untrusted_content [^\n]*id="([0-9a-f-]{36})"[^\n]*>)\n([\s\S]*?)\n<\/untrusted_content>$/m.exec(text)
  if (!m) throw changed('no rows block')
  const lines = m[3].split('\n')
  const at = lines.findIndex((l) => l === 'id | version' || l.startsWith('id | version | '))
  if (at < 0) throw changed('no column line')
  const columns = split(lines[at]).slice(2)
  const rows = lines.slice(at + 1).map((l) => {
    const [id, version, ...cells] = split(l)
    if (!/^[0-9a-f-]{36}$/.test(id) || cells.length !== columns.length) throw changed('a row does not match the columns; a property name may contain " | "')
    return { id, version, cells }
  })
  const around = [...text.slice(0, m.index).split('\n'), ...text.slice(m.index + m[0].length).split('\n')].filter(Boolean)
  const next = around.map((l) => /^next cursor: (\S+)$/.exec(l)?.[1]).find(Boolean) ?? null
  const notes = around.filter((l) => !/^(?:next cursor: |\(end of results\)|\d+ row\(s\)|collection [0-9a-f-]{36};)/.test(l))
  const total = around.map((l) => /^\d+ row\(s\).*; total (\d+)$/.exec(l)?.[1]).find(Boolean)
  return { collectionId: m[2], mark: m[1], columns, rows, next, ...(total !== undefined ? { total: Number(total) } : {}), notes }
}

export interface GroupTable {
  collectionId: string
  mark: string
  /** property, rows, and the measure when one was asked for; empty without a group */
  columns: string[]
  groups: string[][]
  total: number
  /** the measure over all rows ("none": no number in them) */
  value?: string
  notes: string[]
}

/** query_rows with groupBy / measure (docs/adr/2870-*). */
export function parseGroups(text: string): GroupTable {
  const m = /^(<untrusted_content [^\n]*id="([0-9a-f-]{36})"[^\n]*>)\n([\s\S]*?)\n<\/untrusted_content>$/m.exec(text)
  const around = m ? [...text.slice(0, m.index).split('\n'), ...text.slice(m.index + m[0].length).split('\n')].filter(Boolean) : []
  const t = around.map((l) => /^total (\d+) row\(s\) you can see(?:; (?:sum|avg|min|max) (\S+?))?(?:; (.*))?$/.exec(l)).find(Boolean)
  // a server before 0.29 does not know the arguments and answers with rows
  if (!m || !t) throw new CliError(EXIT.FAILED, 'this server has no --group-by / --measure yet (Inkling 0.29); its answer was rows')
  const [, head, ...groups] = m[3].split('\n')
  return {
    collectionId: m[2],
    mark: m[1],
    columns: head === undefined ? [] : split(head),
    groups: groups.map(split),
    total: Number(t[1]),
    ...(t[2] !== undefined ? { value: t[2] } : {}),
    notes: [...around.filter((l) => !l.startsWith('total ') && !/^collection [0-9a-f-]{36};/.test(l)), ...(t[3] ? [t[3]] : [])],
  }
}

export type FieldType =
  | 'title' | 'text' | 'url' | 'email' | 'phone' | 'number' | 'checkbox' | 'date' | 'person' | 'select' | 'multiSelect' | 'relation' | 'files' | 'readonly'

export interface Field {
  name: string
  type: FieldType
  /** select / multiSelect: the option names as the server joined them with ", " */
  options?: string
}

/** query_rows(describe=true): one `- Name (type…)` line per property. */
export function parseDescribe(text: string): { collectionId: string; fields: Field[] } {
  const m = /^<untrusted_content [^\n]*id="([0-9a-f-]{36})"[^\n]*>\n([\s\S]*?)\n<\/untrusted_content>$/m.exec(text)
  if (!m) throw changed('no field list')
  const lines = m[2].split('\n')
  const from = lines.indexOf('Fields:')
  const to = lines.findIndex((l, i) => i > from && l.startsWith('Duplicate or reserved names:'))
  if (from < 0 || to < 0) throw changed('no field list')
  const fields: Field[] = []
  for (const l of lines.slice(from + 1, to)) {
    const pick = /^- (.*?) \((select|multiSelect): (.*)\)$/.exec(l)
    if (pick) {
      fields.push({ name: pick[1], type: pick[2] as FieldType, options: pick[3] === 'no options' ? '' : pick[3] })
      continue
    }
    const plain = /^- (.*) \((title|text|url|email|phone|number|checkbox|date|person)\)$/.exec(l)
    if (plain) {
      fields.push({ name: plain[1], type: plain[2] as FieldType })
      continue
    }
    const rel = /^- (.*?) \((?:relation → |parent item: ).*\)$/.exec(l)
    if (rel) {
      fields.push({ name: rel[1], type: 'relation' })
      continue
    }
    const files = /^- (.*?) \(files\b.*\)$/.exec(l)
    if (files) {
      fields.push({ name: files[1], type: 'files' })
      continue
    }
    const ro = /^- (.*?) \((?:.*read-only)\)$/.exec(l)
    if (ro) fields.push({ name: ro[1], type: 'readonly' })
    // a type this CLI does not know is left out: a column for it is refused as unknown
  }
  return { collectionId: m[1], fields }
}
