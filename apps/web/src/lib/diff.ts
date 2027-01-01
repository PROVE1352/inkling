import { joinTableRows, type DiffOpDTO } from '@inkling/shared'

// What DiffView draws (docs/adr/2955-*): the edit script of two Markdown texts as blocks a person reads. Lines that
// were changed carry the words that changed, tables are tables with the cells that changed, and pictures are pictures.
// Pure. Whatever is not known here stays as it was written: a reviewer must see all that a suggestion brings.

export type Mark = '=' | '-' | '+'
/** `url`: where a link goes, shown only where it changed. */
export type Token = { k: 'text' | 'img' | 'br' | 'url'; s: string; url?: string; style?: 'b' | 'i' | 's' | 'code' }
export type Piece = Token & { t: Mark }
export type LineKind = 'p' | 'h' | 'li' | 'quote' | 'code' | 'hr'
export interface Shape {
  kind: LineKind
  /** Heading level, or depth of a list item. */
  level?: number
  /** What stands before a list item: `•`, `3.`, or a box. */
  marker?: string
  checked?: boolean
}
/** '~': both sides are there, `pieces` says which words. */
export type State = Mark | '~'
export type LineBlock = Shape & { b: 'line'; t: State; pieces: Piece[] }
export interface CellDiff {
  t: State
  pieces: Piece[]
}
export type TableRow = { t: State; cells: CellDiff[] } | { t: 'skip'; count: number }
export interface TableBlock {
  b: 'table'
  t: State
  head: CellDiff[]
  rows: TableRow[]
}
/** Columns were made, taken away or resized: their marks are not text. */
export type LayoutBlock = { b: 'layout'; t: State }
export type Block = LineBlock | TableBlock | LayoutBlock
export type View = Block | { b: 'skip'; blocks: Block[] }

const ESCAPED = /\\([!-/:-@[-`{-~])/g
const plain = (s: string) => s.replace(ESCAPED, '$1').replace(/&#x20;|&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** What a sign opens, where the end is never far: from a picture, a link or code only the beginning. */
const SIGN = new RegExp(
  [
    /(!?)\[/.source, // 1
    '(`+)', // 2 code
    /\*\*((?:\\.|[^*\\])+)\*\*/.source, // 3 bold
    /~~((?:\\.|[^~\\])+)~~/.source, // 4 struck
    /\*((?:\\.|[^*\s\\])(?:(?:\\.|[^*\\])*(?:\\.|[^*\s\\]))?)\*/.source, // 5 italic
    /(<br\s*\/?>)/.source, // 6
    /\\./.source,
  ].join('|'),
  'gi',
)
const IMAGE_ADDRESS = /\(((?:\\.|[^()\s\\]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)/y
const LINK_ADDRESS = /\(((?:\\.|[^()\s\\]|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/y

/** The first `]` from `from` on that is not escaped. */
function closing(md: string, from: number): number {
  for (let i = from; i < md.length; i++) {
    if (md[i] === '\\') i++
    else if (md[i] === ']') return i
  }
  return md.length
}

/**
 * Code that opens with the `length` backticks at `at`: as many of them as another run has, or as fit twice into this one. `runs` are all runs of the
 * line. The same as /(`+)(.+?)\1(?!`)/, which takes seconds for a long line of backticks.
 */
function codeAt(md: string, at: number, length: number, runs: { at: number; n: number; longest: number }[]): { s: string; end: number } | null {
  const own = Math.floor((length - 1) / 2)
  let next = 0
  for (let hi = runs.length; next < hi; ) {
    const mid = (next + hi) >> 1
    if (runs[mid].at > at) hi = mid
    else next = mid + 1
  }
  const n = Math.max(Math.min(length, runs[next]?.longest ?? 0), own)
  if (n < 1) return null
  let end = at + length
  if (n > own) {
    while (runs[next].n < n) next++
    end = runs[next].at + runs[next].n
  }
  return { s: md.slice(at + n, end - n), end }
}

/** The inline part of a line of Markdown, without its signs. Each sign is looked at once, however many of them wait for an end that never comes. */
export function inlineTokens(md: string, style?: Token['style']): Token[] {
  const out: Token[] = []
  const text = (s: string, st = style) => {
    if (s) out.push({ k: 'text', s: st === 'code' ? s : plain(s), ...(st ? { style: st } : {}) })
  }
  let from = 0
  const upTo = (at: number, end: number) => {
    text(md.slice(from, at))
    from = end
  }
  let close = -1
  /** The address behind `close`, as of a picture and as of a link. */
  let address: [RegExpExecArray | null, RegExpExecArray | null] = [null, null]
  const addressAt = (rule: RegExp, at: number) => {
    rule.lastIndex = at
    return rule.exec(md)
  }
  let runs: { at: number; n: number; longest: number }[] | undefined
  const sign = new RegExp(SIGN)
  for (let m = sign.exec(md); m; m = sign.exec(md)) {
    const at = m.index
    if (m[0].startsWith('\\')) continue // an escaped sign is text, and nothing starts at it
    if (m[1] !== undefined) {
      const inside = at + m[0].length
      if (close < inside) {
        close = closing(md, inside)
        address = [addressAt(IMAGE_ADDRESS, close + 1), addressAt(LINK_ADDRESS, close + 1)]
      }
      const to = address[m[1] ? 0 : 1]
      if (to && (m[1] || close > inside)) {
        upTo(at, close + 1 + to[0].length)
        const s = md.slice(inside, close)
        if (m[1]) out.push({ k: 'img', s: plain(s), url: plain(to[1]) })
        else out.push(...inlineTokens(s, style), { k: 'url', s: plain(to[1]) })
        sign.lastIndex = from
      } else sign.lastIndex = at + 1
      continue
    }
    if (m[2] !== undefined) {
      if (!runs) {
        runs = Array.from(md.matchAll(/`+/g), (r) => ({ at: r.index, n: r[0].length, longest: r[0].length }))
        for (let i = runs.length - 2; i >= 0; i--) runs[i].longest = Math.max(runs[i].n, runs[i + 1].longest)
      }
      const code = codeAt(md, at, m[2].length, runs)
      if (code) {
        upTo(at, code.end)
        text(code.s, 'code')
        sign.lastIndex = from
      } else sign.lastIndex = at + 1
      continue
    }
    upTo(at, at + m[0].length)
    if (m[3] !== undefined) out.push(...inlineTokens(m[3], 'b'))
    else if (m[4] !== undefined) out.push(...inlineTokens(m[4], 's'))
    else if (m[5] !== undefined) out.push(...inlineTokens(m[5], 'i'))
    else out.push({ k: 'br', s: '\n' })
  }
  text(md.slice(from))
  return out
}

const WORDS = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu
const words = (tokens: Token[]): Token[] => tokens.flatMap((t) => (t.k === 'text' ? (t.s.match(WORDS) ?? []).map((s) => ({ ...t, s })) : [t]))
const keyOf = (t: Token) => `${t.k}${t.style ?? ''}\u0000${t.url ?? ''}\u0000${t.k === 'img' ? '' : t.s}`
const isSpace = (t: Token) => t.k === 'text' && !t.s.trim()

/** Longest common run of a and b as an edit script; null when it would be too much work. */
function script<X>(a: X[], b: X[], same: (x: X, y: X) => boolean, max = 400_000): { t: Mark; a?: X; b?: X }[] | null {
  let pre = 0
  while (pre < a.length && pre < b.length && same(a[pre], b[pre])) pre++
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre && same(a[a.length - 1 - suf], b[b.length - 1 - suf])) suf++
  const n = a.length - pre - suf
  const m = b.length - pre - suf
  if (n * m > max) return null
  const w = m + 1
  const len = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i * w + j] = same(a[pre + i], b[pre + j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
  const out: { t: Mark; a?: X; b?: X }[] = []
  for (let i = 0; i < pre; i++) out.push({ t: '=', a: a[i], b: b[i] })
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && same(a[pre + i], b[pre + j])) out.push({ t: '=', a: a[pre + i++], b: b[pre + j++] })
    else if (i < n && (j === m || len[(i + 1) * w + j] >= len[i * w + j + 1])) out.push({ t: '-', a: a[pre + i++] })
    else out.push({ t: '+', b: b[pre + j++] })
  }
  for (let k = suf; k > 0; k--) out.push({ t: '=', a: a[a.length - k], b: b[b.length - k] })
  return out
}

/** Neighbours of one mark and look are one piece. */
function joined(pieces: Piece[]): Piece[] {
  const out: Piece[] = []
  for (const p of pieces) {
    const last = out.at(-1)
    if (last && last.k === 'text' && p.k === 'text' && last.t === p.t && last.style === p.style) last.s += p.s
    else out.push({ ...p })
  }
  return out
}

const all = (tokens: Token[], t: Mark): Piece[] => joined(tokens.map((x) => ({ ...x, t })))

/** Both texts in one line: what stayed once, and at each change first what went, then what came. */
export function wordPieces(before: Token[], after: Token[]): Piece[] {
  const ops = script(words(before), words(after), (x, y) => keyOf(x) === keyOf(y))
  if (!ops) return [...all(before, '-'), ...all(after, '+')]
  const out: Piece[] = []
  let i = 0
  while (i < ops.length) {
    if (ops[i].t === '=') {
      out.push({ ...ops[i].b!, t: '=' })
      i++
      continue
    }
    // a space between two changed words belongs to the change: it reads as one, not as a comb
    let end = i
    for (let j = i; j < ops.length && (ops[j].t !== '=' || isSpace(ops[j].b!)); j++) if (ops[j].t !== '=') end = j + 1
    const run = ops.slice(i, end)
    for (const o of run) if (o.a) out.push({ ...o.a, t: '-' })
    for (const o of run) if (o.b) out.push({ ...o.b, t: '+' })
    i = end
  }
  return joined(out)
}

/** Share of words two texts have in common, 0 to 1. */
function likeness(a: Token[], b: Token[]): number {
  const x = words(a).filter((t) => !isSpace(t))
  const y = words(b).filter((t) => !isSpace(t))
  if (!x.length || !y.length) return x.length === y.length ? 1 : 0
  const left = new Map<string, number>()
  for (const t of x) left.set(keyOf(t), (left.get(keyOf(t)) ?? 0) + 1)
  let common = 0
  for (const t of y) {
    const n = left.get(keyOf(t)) ?? 0
    if (n) {
      common++
      left.set(keyOf(t), n - 1)
    }
  }
  return (2 * common) / (x.length + y.length)
}

/** Which removed thing became which added one, in order; what has no partner stands alone. */
function pairs<X>(dels: X[], adds: X[], like: (a: X, b: X) => number, least: number): { a?: X; b?: X }[] {
  const n = dels.length
  const m = adds.length
  if (!n || !m || n * m > 4_000) return [...dels.map((a) => ({ a })), ...adds.map((b) => ({ b }))]
  const w = m + 1
  const best = new Float64Array((n + 1) * w)
  const score = new Float64Array(n * m)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const s = like(dels[i], adds[j])
      score[i * m + j] = s >= least ? s : -1
      best[i * w + j] = Math.max(best[(i + 1) * w + j], best[i * w + j + 1], s >= least ? s + best[(i + 1) * w + j + 1] : 0)
    }
  const out: { a?: X; b?: X }[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && score[i * m + j] >= 0 && best[i * w + j] === score[i * m + j] + best[(i + 1) * w + j + 1]) out.push({ a: dels[i++], b: adds[j++] })
    else if (i < n && (j === m || best[i * w + j] === best[(i + 1) * w + j])) out.push({ a: dels[i++] })
    else out.push({ b: adds[j++] })
  }
  return out
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

const LAYOUT = /^\s*<!--\s*(\/?)inkling:(columns|column)(?:\s+\{"widths":\[[\d.,\s]*\]\})?\s*-->\s*$/
const TABLE_LINE = /^\s*\|.*\|\s*$/
const FENCE = /^\s*(`{3,}|~{3,})/

interface Line extends Shape {
  t: Mark
  tokens: Token[]
}

function lineOf(t: Mark, s: string, code: boolean): Line {
  if (code) return { t, kind: 'code', tokens: [{ k: 'text', s }] }
  let m = /^\s*(#{1,6})\s+(.*)$/.exec(s)
  if (m) return { t, kind: 'h', level: m[1].length, tokens: inlineTokens(m[2]) }
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(s)) return { t, kind: 'hr', tokens: [] }
  m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(s)
  if (m) {
    const level = Math.min(6, Math.floor(m[1].replace(/\t/g, '    ').length / 2))
    return { t, kind: 'li', level, marker: /\d/.test(m[2]) ? m[2] : '•', ...(m[3] !== undefined ? { checked: m[3] !== ' ' } : {}), tokens: inlineTokens(m[4]) }
  }
  m = /^\s*>\s?(.*)$/.exec(s)
  if (m) return { t, kind: 'quote', tokens: inlineTokens(m[1]) }
  return { t, kind: 'p', tokens: inlineTokens(s.trim()) }
}

const shapeOf = ({ kind, level, marker, checked }: Shape): Shape => ({ kind, ...(level !== undefined ? { level } : {}), ...(marker !== undefined ? { marker } : {}), ...(checked !== undefined ? { checked } : {}) })
const looks = (l: Shape) => `${l.kind}${l.level ?? ''}${l.checked ?? ''}${l.marker && l.marker !== '•' ? '1' : ''}`

function lineBlocks(lines: Line[]): LineBlock[] {
  const out: LineBlock[] = []
  let i = 0
  while (i < lines.length) {
    if (lines[i].t === '=') {
      out.push({ b: 'line', ...shapeOf(lines[i]), t: '=', pieces: all(lines[i].tokens, '=') })
      i++
      continue
    }
    let j = i
    while (j < lines.length && lines[j].t !== '=') j++
    const run = lines.slice(i, j)
    i = j
    for (const { a, b } of pairs(run.filter((l) => l.t === '-'), run.filter((l) => l.t === '+'), (x, y) => likeness(x.tokens, y.tokens) - (looks(x) === looks(y) ? 0 : 0.05), 0.35)) {
      if (!a || !b) {
        const l = (a ?? b)!
        out.push({ b: 'line', ...shapeOf(l), t: l.t, pieces: all(l.tokens, l.t) })
        continue
      }
      const pieces = wordPieces(a.tokens, b.tokens)
      if (looks(a) === looks(b) || pieces.some((p) => p.t !== '=')) out.push({ b: 'line', ...shapeOf(b), t: '~', pieces })
      // the same words as another kind of block: both, or nothing would be seen
      else out.push({ b: 'line', ...shapeOf(a), t: '-', pieces: all(a.tokens, '-') }, { b: 'line', ...shapeOf(b), t: '+', pieces: all(b.tokens, '+') })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export function tableCells(line: string): string[] {
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const out: string[] = []
  let cell = ''
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) cell += s[i] + s[++i]
    else if (s[i] === '|') {
      out.push(cell.trim())
      cell = ''
    } else cell += s[i]
  }
  return [...out, cell.trim()]
}

const isRule = (cells: string[]) => cells.every((c) => /^:?-+:?$/.test(c))
type Row = { t: Mark; cells: Token[][] }

function cellDiff(a: Token[] | undefined, b: Token[] | undefined): CellDiff {
  if (!a) return { t: b?.length ? '+' : '=', pieces: all(b ?? [], '+') }
  if (!b) return { t: a.length ? '-' : '=', pieces: all(a, '-') }
  const pieces = wordPieces(a, b)
  if (pieces.every((p) => p.t === '=')) return { t: '=', pieces }
  // little in common: the old text, then the new one, instead of a mix of both
  if (a.length && b.length && likeness(a, b) < 0.35) return { t: '~', pieces: [...all(a, '-'), { k: 'br', s: '\n', t: '=' }, ...all(b, '+')] }
  return { t: '~', pieces }
}

function tableBlock(ops: { t: Mark; s: string }[], fold: boolean): TableBlock | null {
  const rows: Row[] = ops.map((o) => ({ t: o.t, cells: tableCells(o.s) })).filter((r) => !isRule(r.cells)).map((r) => ({ t: r.t, cells: r.cells.map((c) => inlineTokens(c)) }))
  const old = rows.filter((r) => r.t !== '+')
  const now = rows.filter((r) => r.t !== '-')
  if (!old.length && !now.length) return null
  const whole: Mark | null = !old.length ? '+' : !now.length ? '-' : null
  if (whole || rows.every((r) => r.t === '=')) {
    const t = whole ?? '='
    const [head, ...body] = rows.map((r) => r.cells.map((c): CellDiff => ({ t, pieces: all(c, t) })))
    return { b: 'table', t, head, rows: body.map((cells) => ({ t, cells })) }
  }

  // the columns of both, side by side, by their names
  const name = (c: Token[]) => c.map(keyOf).join('')
  const cols: { a?: number; b?: number }[] = []
  const index = (cells: Token[][]) => cells.map((c, i) => ({ n: name(c), i }))
  const named = script(index(old[0].cells), index(now[0].cells), (x, y) => x.n === y.n) ?? []
  for (let i = 0; i < named.length; ) {
    if (named[i].t === '=') {
      cols.push({ a: named[i].a!.i, b: named[i].b!.i })
      i++
      continue
    }
    let j = i
    while (j < named.length && named[j].t !== '=') j++
    const gone = named.slice(i, j).flatMap((x) => (x.t === '-' ? [x.a!.i] : []))
    const came = named.slice(i, j).flatMap((x) => (x.t === '+' ? [x.b!.i] : []))
    // as many as before: they were renamed
    if (gone.length === came.length) gone.forEach((a, k) => cols.push({ a, b: came[k] }))
    else cols.push(...gone.map((a) => ({ a })), ...came.map((b) => ({ b })))
    i = j
  }
  const wide = Math.max(...rows.map((r) => r.cells.length))
  for (let i = cols.length; i < wide && old[0].cells.length === now[0].cells.length; i++) cols.push({ a: i, b: i })
  const row = (a: Row | undefined, b: Row | undefined): { t: State; cells: CellDiff[] } => {
    if (!a || !b) {
      const t: Mark = a ? '-' : '+'
      return { t, cells: cols.map((c) => ({ t, pieces: all((a ? c.a !== undefined && a.cells[c.a] : c.b !== undefined && b!.cells[c.b]) || [], t) })) }
    }
    const cells = cols.map((c) => cellDiff(c.a === undefined ? undefined : (a.cells[c.a] ?? []), c.b === undefined ? undefined : (b.cells[c.b] ?? [])))
    return { t: cells.some((c) => c.t !== '=') ? '~' : '=', cells }
  }
  /** Rows are the same row when most cells are, or when they start alike and share something more. */
  const like = (x: Row, y: Row) => {
    let same = 0
    let sum = 0
    let n = 0
    for (const c of cols) {
      if (c.a === undefined || c.b === undefined) continue
      const p = x.cells[c.a] ?? []
      const q = y.cells[c.b] ?? []
      if (!p.length && !q.length) continue
      n++
      // an empty cell that was filled in says nothing against its being the same row
      const l = p.length && q.length ? likeness(p, q) : 0.5
      sum += l
      if (l === 1) same++
    }
    if (!n) return 0
    const first = cols.find((c) => c.a !== undefined && c.b !== undefined)
    const key = first && name(x.cells[first.a!] ?? []) === name(y.cells[first.b!] ?? []) && (x.cells[first.a!] ?? []).length > 0
    return sum / n + (key ? 0.3 : 0) + (same === n ? 0.1 : 0)
  }

  const body: Exclude<TableRow, { t: 'skip' }>[] = []
  const rest = rows.filter((r) => r !== old[0] && r !== now[0])
  for (let i = 0; i < rest.length; ) {
    if (rest[i].t === '=') {
      body.push(row(rest[i], rest[i]))
      i++
      continue
    }
    let j = i
    while (j < rest.length && rest[j].t !== '=') j++
    const run = rest.slice(i, j)
    for (const { a, b } of pairs(run.filter((r) => r.t === '-'), run.filter((r) => r.t === '+'), like, 0.4)) body.push(row(a, b))
    i = j
  }
  const head = row(old[0], now[0])
  const shown: TableRow[] = []
  for (const r of body) {
    const last = shown.at(-1)
    if (!fold || r.t !== '=') shown.push(r)
    else if (last?.t === 'skip') last.count++
    else shown.push({ t: 'skip', count: 1 })
  }
  return { b: 'table', t: head.t !== '=' || body.some((r) => r.t !== '=') ? '~' : '=', head: head.cells, rows: shown }
}

// ---------------------------------------------------------------------------
// The whole text
// ---------------------------------------------------------------------------

/** The blocks of an edit script, in reading order. Blank lines and the marks of columns are not among them. */
export function diffBlocks(ops: readonly DiffOpDTO[], { fold = true }: { fold?: boolean } = {}): Block[] {
  const units: { t: Mark; s: string }[] = ops.flatMap((o) => o.s.split('\n').map((s) => ({ t: o.t, s })))
  const out: Block[] = []
  let lines: Line[] = []
  const flush = () => {
    out.push(...lineBlocks(lines))
    lines = []
  }
  // a fence of one side only opens code on that side only
  const open: Record<'a' | 'b', string | null> = { a: null, b: null }
  for (let i = 0; i < units.length; i++) {
    const { t, s } = units[i]
    const sides: ('a' | 'b')[] = t === '=' ? ['a', 'b'] : t === '-' ? ['a'] : ['b']
    const inCode = sides.some((x) => open[x])
    const fence = FENCE.exec(s)?.[1]
    if (fence) {
      for (const x of sides) {
        if (!open[x]) open[x] = fence
        else if (fence[0] === open[x]![0] && fence.length >= open[x]!.length && s.trim() === fence) open[x] = null
      }
      // the language is worth a line only when it changed
      if (t !== '=' && !/^(?:```|~~~)$/.test(s.trim())) lines.push(lineOf(t, s.trim(), true))
      continue
    }
    if (inCode) {
      lines.push(lineOf(t, s, true))
      continue
    }
    if (!s.trim()) continue
    const layout = LAYOUT.exec(s)
    if (layout) {
      if (t === '=' || layout[1] || layout[2] !== 'columns') continue
      flush()
      const last = out.at(-1)
      if (last?.b === 'layout' && last.t !== t) last.t = '~'
      else out.push({ b: 'layout', t })
      continue
    }
    if (TABLE_LINE.test(s)) {
      let j = i
      while (j < units.length && (TABLE_LINE.test(units[j].s) || (!units[j].s.trim() && units[j].t !== '='))) j++
      flush()
      const table = tableBlock(units.slice(i, j).filter((u) => u.s.trim()), fold)
      if (table) out.push(table)
      i = j - 1
      continue
    }
    lines.push(lineOf(t, s, false))
  }
  flush()
  return out
}

/** Long unchanged stretches folded, `context` blocks kept next to each change. */
export function foldBlocks(blocks: Block[], context = 1): View[] {
  const near = new Set<number>()
  blocks.forEach((b, i) => {
    if (b.t !== '=') for (let k = i - context; k <= i + context; k++) near.add(k)
  })
  const out: View[] = []
  for (let i = 0; i < blocks.length; ) {
    if (near.has(i)) {
      out.push(blocks[i++])
      continue
    }
    let j = i
    while (j < blocks.length && !near.has(j)) j++
    // a button in the place of one or two lines saves nothing
    if (j - i < 3) out.push(...blocks.slice(i, j))
    else out.push({ b: 'skip', blocks: blocks.slice(i, j) })
    i = j
  }
  return out
}

/** How many places were changed, added and removed: a table counts by its rows. */
export function countChanges(blocks: Block[]): { changed: number; added: number; removed: number } {
  const n = { changed: 0, added: 0, removed: 0 }
  const add = (t: State | 'skip') => {
    if (t === '~') n.changed++
    else if (t === '+') n.added++
    else if (t === '-') n.removed++
  }
  for (const b of blocks) {
    if (b.b !== 'table' || b.t !== '~') add(b.t)
    else {
      if (b.head.some((c) => c.t !== '=')) n.changed++
      for (const r of b.rows) if (b.head.every((c) => c.t === '=') || r.t !== '~') add(r.t)
    }
  }
  return n
}

/** The blocks of a change that is known by its two texts alone (a part of a suggestion); null when nothing of it would be seen. */
export function changeBlocks(before: string, after: string): Block[] | null {
  const lines = (s: string) => (s ? joinTableRows(s).split('\n') : [])
  const [a, b] = [lines(before), lines(after)]
  // line by line, so that a table meets the table it was and a paragraph its own
  const ops = script(a, b, (x, y) => x === y)?.map((o): DiffOpDTO => ({ t: o.t, s: (o.b ?? o.a)! })) ?? [...a.map((s): DiffOpDTO => ({ t: '-', s })), ...b.map((s): DiffOpDTO => ({ t: '+', s }))]
  const blocks = diffBlocks(ops)
  const seen = (b: Block) => b.b !== 'line' || b.t !== '~' || b.pieces.some((p) => p.t !== '=')
  return blocks.some((b) => b.t !== '=' && seen(b)) ? blocks : null
}

/** What a line of Markdown says, without its signs: for a name in a list. */
export function plainLine(md: string): string {
  const cells = TABLE_LINE.test(md) ? tableCells(md) : [md]
  return cells
    .map((c) => lineOf('=', c, false).tokens.map((t) => (t.k === 'url' ? '' : t.k === 'br' ? ' ' : t.s)).join(''))
    .filter(Boolean)
    .join(' · ')
}

/** The blocks of one text, nothing marked. */
export const textBlocks = (md: string): Block[] => diffBlocks([{ t: '=', s: joinTableRows(md) }], { fold: false })
