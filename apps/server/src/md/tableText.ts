import type { AnyBlock, Inline, LinkInline, StyledText } from './convert'

/**
 * A plain table as Markdown, straight from its cells (docs/adr/3120-*).
 *
 * BlockNote writes Markdown by building the HTML of every block in JSDOM, printing it and parsing it
 * again: a cell is a `<td>` with a `<p>` in it, so a page of tables spent 9 of 10 parts of its
 * conversion there. Most cells are text, bold text or a link, and their Markdown needs no DOM.
 *
 * The text is, character for character, what BlockNote (0.51) writes; tableText.test.ts compares the
 * two over random tables. What this file does not know for certain (merged cells, two styles on one
 * piece of text, pictures, unusual addresses) returns null, and BlockNote writes that table.
 */

type Cell = Inline[] | { type?: string; content?: Inline[]; props?: { colspan?: number; rowspan?: number } }
interface Table {
  rows?: { cells?: Cell[] }[]
  headerRows?: number
  headerCols?: number
}

/** Styles that Markdown has no sign for: BlockNote drops them. */
const UNSEEN = new Set(['underline', 'textColor', 'backgroundColor'])
const SEEN = new Set(['bold', 'italic', 'strike', 'code'])
/** Characters an HTML parser may change, line breaks (an own node), and halves of a pair. */
// eslint-disable-next-line no-control-regex
const ODD = /[\u0000-\u0008\u000a-\u001f\u007f]|\p{Cs}/u
/** Addresses that come through BlockNote's link mark as they are. */
const PLAIN_HREF = /^(?:https?:\/\/[\x21-\x7e]+|\/files\/[0-9a-f-]+)$/i

/** The one style of a run that shows, '' for none, null for a run this file leaves to BlockNote. */
function styleOf(t: StyledText): string | null {
  if (typeof t.text !== 'string' || ODD.test(t.text)) return null
  const on = Object.entries(t.styles ?? {}).filter(([, v]) => v)
  if (on.length === 0) return ''
  const [name] = on[0]
  if (on.length > 1) return null
  return SEEN.has(name) ? name : UNSEEN.has(name) ? '' : null
}

/** Spaces at the end go outside of the signs, as BlockNote writes them; not where a Unicode line separator is in the text. */
function emphasis(text: string, sign: string): string {
  const cut = text.trimEnd()
  const body = /[\u2028\u2029]/.test(cut) ? text : cut
  return body ? `${sign}${body}${sign}${text.slice(body.length)}` : text
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length))
  const fence = '`'.repeat(longest + 1)
  return fence + (text.startsWith('`') || text.endsWith('`') ? ` ${text} ` : text) + fence
}

function runText(text: string, style: string): string {
  if (style === 'bold') return emphasis(text, '**')
  if (style === 'italic') return emphasis(text, '*')
  if (style === 'strike') return `~~${text}~~`
  return style === 'code' ? codeSpan(text) : text
}

function cellText(cell: Cell | undefined): string | null {
  if (!cell || typeof cell !== 'object') return null
  let inlines: Inline[] | undefined
  if (Array.isArray(cell)) inlines = cell
  else {
    if (cell.type !== 'tableCell' || (cell.props?.colspan ?? 1) !== 1 || (cell.props?.rowspan ?? 1) !== 1) return null
    inlines = cell.content ?? []
  }
  if (!Array.isArray(inlines)) return null
  let out = ''
  let run = ''
  let runStyle = ''
  let afterLink = false
  const flush = () => {
    if (run) out += runText(run, runStyle)
    run = ''
  }
  for (const inl of inlines) {
    if (inl?.type === 'text') {
      const t = inl as StyledText
      const style = styleOf(t)
      if (style === null) return null
      if (!t.text) continue
      if (style !== runStyle) flush()
      // neighbours of one style are one piece of text
      runStyle = style
      run += t.text
      afterLink = false
    } else if (inl?.type === 'link') {
      const { href, content } = inl as LinkInline
      if (afterLink || typeof href !== 'string' || !PLAIN_HREF.test(href) || !Array.isArray(content)) return null
      if (!content.every((c) => c?.type === 'text' && styleOf(c) === '' && !Object.values(c.styles ?? {}).some(Boolean))) return null
      const text = content.map((c) => c.text).join('')
      if (!text) return null
      flush()
      out += text === href ? href : `[${text}](${href.replace(/[\\()]/g, '\\$&')})`
      afterLink = true
    } else return null
  }
  flush()
  return out.trim().replace(/\|/g, '\\|')
}

/** The table's lines without the blank line after them, or null when BlockNote has to write it. */
export function tableText(content: AnyBlock['content']): string | null {
  const table = content as Table | undefined
  const rows = table?.rows
  if (!Array.isArray(rows) || !rows.length) return null
  const cols = rows[0].cells?.length ?? 0
  if (!cols) return null
  const grid: string[][] = []
  const widths = new Array<number>(cols).fill(10)
  for (const row of rows) {
    if (row.cells?.length !== cols) return null
    const line: string[] = []
    for (let c = 0; c < cols; c++) {
      const text = cellText(row.cells[c])
      if (text === null) return null
      line.push(text)
      if (text.length > widths[c]) widths[c] = text.length
    }
    grid.push(line)
  }
  const print = (cells: string[]) => `|${cells.map((s, c) => ` ${s.padEnd(widths[c])} `).join('|')}|`
  // a table without a header row gets an empty one: Markdown has no other kind
  const head = (table!.headerRows ?? 0) > 0 || (table!.headerCols ?? 0) > 0 ? grid.shift()! : widths.map(() => '')
  return [print(head), print(widths.map((w) => '-'.repeat(w))), ...grid.map(print)].join('\n')
}
