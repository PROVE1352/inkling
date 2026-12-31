import * as Y from 'yjs'

/**
 * Rows of tables an agent's write took out of the page (docs/adr/3122-*). A model that writes a table
 * back can lose rows without noticing, and the answer "done" does not tell it. Counted in the
 * document right before and right after the write, in the same transaction, so a person typing in
 * another table meanwhile is not part of it.
 */
export interface TableCount {
  tables: number
  rows: number
}

export interface TableLoss {
  /** Before and after. */
  tables: [number, number]
  rows: [number, number]
}

/** Fewer than this many rows gone is an ordinary edit, unless a whole table went. */
export const ROWS_WORTH_SAYING = 3

export function countTables(doc: Y.Doc): TableCount {
  const n: TableCount = { tables: 0, rows: 0 }
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const c of node.toArray()) {
      if (!(c instanceof Y.XmlElement)) continue
      if (c.nodeName === 'table') {
        n.tables++
        n.rows += c.length
      } else if (c.nodeName === 'blockGroup' || c.nodeName === 'blockContainer' || c.nodeName === 'columnList' || c.nodeName === 'column') walk(c)
    }
  }
  walk(doc.getXmlFragment('document'))
  return n
}

/** What is worth saying, or null: rows that went and did not come back somewhere else on the page. */
export function tableLoss(before: TableCount, after: TableCount): TableLoss | null {
  const gone = before.rows - after.rows
  if (gone < ROWS_WORTH_SAYING && !(gone > 0 && after.tables < before.tables)) return null
  return { tables: [before.tables, after.tables], rows: [before.rows, after.rows] }
}

/** The line in an agent's answer. */
export function tableLossLine(l: TableLoss | undefined | null): string | null {
  if (!l) return null
  const tables = l.tables[1] < l.tables[0] ? `tables: ${l.tables[0]} -> ${l.tables[1]}, ` : ''
  return `${tables}table rows: ${l.rows[0]} -> ${l.rows[1]} (on the whole page). If you did not mean to remove them, write them back or use restore_version.`
}
