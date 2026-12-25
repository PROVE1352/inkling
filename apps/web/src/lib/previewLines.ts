import { scanInlineMath } from '@inkling/shared/math'
import { latexToText } from './latexText'

/** One line of the link preview card (components/LinkPreview.tsx). */
export interface PreviewLine {
  text: string
  heading?: boolean
  /** Inside a code block: shown with its spaces. */
  code?: boolean
  /** A callout; its lines are in `text`, separated by line breaks. */
  callout?: boolean
  /** Nesting of a list item, 0 = none. */
  indent?: number
  /** A narrow table (TABLE_MAX_COLUMNS); `text` is empty. A wider one becomes lines of "cell · cell". */
  table?: { head: string[] | null; rows: string[][] }
}

/** The card scrolls; past this the page itself is the better place to read. */
export const PREVIEW_MAX_LINES = 200
export const PREVIEW_MAX_CHARS = 20_000

/** More columns than this do not fit next to each other in the card. */
const TABLE_MAX_COLUMNS = 4

const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

function cellsOf(row: string): string[] {
  const inner = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return inner.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
}

/** Text with its marks taken away, outside code spans and math. */
function plainText(s: string, imageLabel: string): string {
  return s
    .replace(/<!--.*?-->/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:u|b|i|s|em|strong|sup|sub|mark|span|details|summary)(?:\s[^<>]*)?>/gi, '')
    .replace(/!\[\[[^[\]]{1,300}\]\]/g, `[${imageLabel}]`)
    .replace(/\[\[([^[\]|]{1,300})(?:\|([^[\]]{1,300}))?\]\]/g, (_, page: string, name?: string) => (name ?? page).trim())
    .replace(/!\[[^\]]{0,300}\]\([^)]*\)/g, `[${imageLabel}]`)
    .replace(/\[((?:[^[\]]|\[[^[\]]{0,100}\]){1,300})\]\((?:[^()]|\([^()]{0,300}\))*\)/g, '$1')
    .replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<![*\\])\*(?![\s*])([^*]+?)(?<![\s\\])\*(?!\*)/g, '$1')
    .replace(/(?<![\p{L}\p{N}_\\])_(?![\s_])([^_]+?)(?<![\s\\])_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

/** One line of Markdown as the reader would see it. */
function inline(s: string, imageLabel: string): string {
  let out = ''
  // odd parts are code spans: nothing in them is a mark
  s.split(/`+([^`]+)`+/).forEach((part, i) => {
    if (i % 2) {
      out += part
      return
    }
    let at = 0
    let marked = ''
    const math: string[] = []
    for (const m of scanInlineMath(part)) {
      marked += part.slice(at, m.start) + `\u0000${math.push(latexToText(m.latex)) - 1}\u0000`
      at = m.end
    }
    out += plainText(marked + part.slice(at), imageLabel).replace(/\u0000(\d+)\u0000/g, (_, n: string) => math[Number(n)])
  })
  return out.trim()
}

/** Lightly turns a page's Markdown into plain preview lines (no renderer). `more`: the page goes on. */
export function mdToLines(md: string, imageLabel: string): { lines: PreviewLine[]; more: boolean } {
  const src = md.replace(/^---\n[\s\S]*?\n---\n?/, '').replace(/\u0000/g, '').split('\n')
  const lines: PreviewLine[] = []
  let chars = 0
  let used = 0
  const full = () => used >= PREVIEW_MAX_LINES || chars >= PREVIEW_MAX_CHARS
  /** False when the card is full. */
  const put = (line: PreviewLine): boolean => {
    used++
    const room = PREVIEW_MAX_CHARS - chars
    if (line.text.length > room) {
      lines.push({ ...line, text: `${line.text.slice(0, room)}…` })
      return false
    }
    chars += line.text.length
    lines.push(line)
    return true
  }
  const listMarks = (s: string) => s.replace(/^[-*+]\s+\[ \]\s+/, '☐ ').replace(/^[-*+]\s+\[[xX]\]\s+/, '☑ ').replace(/^[-*+]\s+/, '• ')
  for (let i = 0; i < src.length; i++) {
    const raw = src[i]
    if (!raw.trim()) continue
    if (full()) return { lines, more: true }
    if (/^\s*```/.test(raw)) {
      for (i++; i < src.length && !/^\s*```/.test(src[i]); i++) {
        if (!src[i].trim()) continue
        if (full() || !put({ text: src[i].trimEnd(), code: true })) return { lines, more: true }
      }
      continue
    }
    if (/^\s*\$\$\s*$/.test(raw)) {
      const from = i + 1
      for (i++; i < src.length && !/^\s*\$\$\s*$/.test(src[i]); ) i++
      const text = latexToText(src.slice(from, i).join(' '))
      if (text && !put({ text })) return { lines, more: true }
      continue
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(raw)) continue // a rule between two parts
    if (raw.includes('|') && src[i + 1]?.includes('-') && src[i + 1].includes('|') && DIVIDER.test(src[i + 1])) {
      const read = (row: string) => cellsOf(row).map((c) => inline(c, imageLabel))
      const head = read(raw)
      const rows: string[][] = []
      let cut = false
      for (i += 2; i < src.length && src[i].trim() && src[i].includes('|'); i++) {
        if (used + rows.length >= PREVIEW_MAX_LINES || chars >= PREVIEW_MAX_CHARS) {
          cut = true
          break
        }
        const row = read(src[i])
        if (!row.some(Boolean)) continue
        chars += row.join('').length
        rows.push(head.map((_, c) => row[c] ?? ''))
      }
      if (!cut) i--
      const named = head.some(Boolean)
      if (head.length <= TABLE_MAX_COLUMNS) {
        if (named || rows.length) lines.push({ text: '', table: { head: named ? head : null, rows } })
        used += rows.length + 1
      } else {
        for (const row of named ? [head, ...rows] : rows) lines.push({ text: row.filter(Boolean).join(' · ') })
        used += rows.length + 1
      }
      if (cut) return { lines, more: true }
      continue
    }
    const callout = /^\s*>\s*\[!\w+\][+-]?\s*(.*)$/.exec(raw)
    if (callout) {
      const body = [callout[1]]
      while (/^\s*>/.test(src[i + 1] ?? '')) body.push(listMarks(src[++i].replace(/^\s*>\s?/, '')))
      const text = body.map((l) => inline(l.replace(/\\\s*$/, ''), imageLabel)).filter(Boolean).join('\n')
      if (text && !put({ text, callout: true })) return { lines, more: true }
      continue
    }
    const line: PreviewLine = { text: '' }
    let text = raw.trimEnd().replace(/(?<!\\)\\$/, '')
    const h = /^#{1,6}\s+(.*)$/.exec(text)
    if (h) {
      text = h[1]
      line.heading = true
    }
    const spaces = /^\s*/.exec(text)![0].replace(/\t/g, '  ').length
    if (spaces >= 2) line.indent = Math.min(6, Math.floor(spaces / 2))
    line.text = inline(listMarks(text.trimStart()).replace(/^>\s?/, '│ '), imageLabel)
    if (line.text && !put(line)) return { lines, more: true }
  }
  return { lines, more: false }
}

/**
 * Where the card goes: below the link when it fits there or there is at least as much room as above,
 * else above; never taller than that room, so its end can always be scrolled into view.
 */
export function previewPlace(link: { top: number; bottom: number }, viewport: number, want: number): { below: boolean; maxHeight: number } {
  const gap = 14 // 6 to the link, 8 to the edge of the window
  const under = viewport - link.bottom - gap
  const over = link.top - gap
  const below = under >= Math.min(want, 260) || under >= over
  return { below, maxHeight: Math.max(120, Math.min(want, below ? under : over)) }
}
