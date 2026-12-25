import { usage } from './errors'

/** RFC 4180: quotes, doubled quotes, separators and line breaks inside quotes; CRLF or LF. */
export function parseCsv(text: string, sep = ','): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let wasQuoted = false
  let line = 1
  let start = 1
  const endCell = () => {
    cells.push(cell)
    cell = ''
    wasQuoted = false
  }
  const endRow = () => {
    endCell()
    if (cells.length > 1 || cells[0] !== '') out.push({ line: start, cells })
    cells = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        } else quoted = false
      } else {
        if (c === '\n') line++
        cell += c
      }
      continue
    }
    if (c === '"' && cell === '' && !wasQuoted) {
      quoted = true
      wasQuoted = true
    } else if (c === sep) endCell()
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      endRow()
      line++
      start = line
    } else cell += c
  }
  if (quoted) throw usage(`line ${start}: a quote is not closed`)
  if (cell !== '' || cells.length || wasQuoted) endRow()
  return out
}

const quote = (s: string) => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)

export const toCsv = (rows: string[][]) => rows.map((r) => r.map(quote).join(',')).join('\n')
