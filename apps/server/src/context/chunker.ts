import { createHash } from 'node:crypto'
import { INLINE_IMAGE_TYPE } from '@inkling/shared'
import { parseInternalHref, sectionLinkMarkdown } from '@inkling/shared/sectionLink'
import { scanInjection } from './injectionScan'
import type { AnyBlock } from '../md/convert'
import { COLUMN_MARK, COLUMNS_CLOSE, columnsOpen } from '../md/notation'
import { estimateTokens, isCjkCode } from './tokens'

/**
 * Splits a BlockNote document into sections at its top-level headings and sections into
 * retrieval chunks (docs/adr/0926-*). Pure: no DB, no editor — used by the section index, the
 * outline/section reads, patch_section and the change feed, so all of them agree on anchors.
 *
 * - Section = a top-level heading block and every top-level block up to the next top-level
 *   heading (any level). Headings nested inside other blocks stay content.
 * - Content before the first heading is the `_intro` section (omitted when empty).
 * - Anchor = slugged heading path joined with '/', e.g. `deploy/rollback`; a repeated path gets
 *   `~2`, `~3`. Slugs keep Unicode letters and digits (Korean stays readable).
 * - A section longer than MAX_CHUNK_TOKENS is split into parts at block boundaries (lines for one
 *   oversized block); parts share the anchor.
 */

/** Bump when chunk text/anchors change shape: the boot backfill then re-indexes every page. */
// 2: page_chunks.suspicious (injection heuristics, docs/adr/0977-*; INJECTION_RULES_VERSION 1).
// 3: no 200 KB text cap, the whole document is indexed up to MAX_CHUNKS_PER_PAGE (docs/adr/1040-*).
// 4: callouts, mentions and embeds are known to the server schema and appear in the text (docs/adr/1500-*).
export const CHUNKER_VERSION = 4
export const MAX_CHUNK_TOKENS = 600
export const INTRO_ANCHOR = '_intro'
/**
 * Safety bound on index rows per page (≈ 3M estimated tokens). The section index covers the whole
 * document below it; a page at the bound is treated as partially indexed (outline/section reads
 * then decode the document instead of answering from the index, docs/adr/1041-*).
 */
export const MAX_CHUNKS_PER_PAGE = 5_000
/** Separator of heading path titles in `headingPath` strings. */
export const PATH_SEP = ' › '

export interface Section {
  anchor: string
  /** BlockNote id of the heading block; null for `_intro`. */
  blockId: string | null
  headingPath: string[]
  level: number
  /** Top-level block index range [start, end) — the heading block is at `start`. */
  start: number
  end: number
  /** Body as light Markdown, heading line excluded. */
  text: string
  /** Short version id of the section (heading path + body): patch_section's baseVersion. */
  version: string
  /** Sum of the estimates of the section's index parts (so the index and a decode agree, docs/adr/1041-*). */
  tokens: number
}

export interface Chunk {
  ord: number
  anchor: string
  blockId: string | null
  headingPath: string
  level: number
  part: number
  text: string
  grams: string
  tokens: number
  /** Injection-like heuristics matched by this chunk (heading path of part 0 included). */
  suspicious: string[]
  hash: string
  sectionHash: string
}

// ---------------------------------------------------------------------------
// inline / block text
// ---------------------------------------------------------------------------

// a section fragment (`#h=…`, docs/adr/2100-*) is part of an internal link
const INTERNAL_HREF_RE = /^\/w\/[0-9a-f-]{36}\/p\/[0-9a-f-]{36}(?:#.*)?$/i

interface InlineLike {
  type?: string
  text?: unknown
  href?: unknown
  content?: unknown
  props?: Record<string, unknown>
}

function inlineText(inl: InlineLike): string {
  if (!inl || typeof inl !== 'object') return ''
  if (inl.type === 'link' && Array.isArray(inl.content)) {
    const label = (inl.content as InlineLike[]).map(inlineText).join('')
    const href = typeof inl.href === 'string' ? inl.href : ''
    if (INTERNAL_HREF_RE.test(href)) {
      const section = parseInternalHref(href)?.section
      return section ? sectionLinkMarkdown(section, label) : `[[${label || 'Untitled'}]]`
    }
    return href && href !== label ? `[${label}](${href})` : label
  }
  if (typeof inl.text === 'string') return inl.text
  if (inl.type === 'mention') return `@${String(inl.props?.label ?? '')}`
  if (inl.type === INLINE_IMAGE_TYPE) return `[image: ${String(inl.props?.name || 'image').replace(/[\r\n|]+/g, ' ')}]`
  return ''
}

export function inlinesText(inlines: unknown): string {
  if (!Array.isArray(inlines)) return ''
  return (inlines as InlineLike[]).map(inlineText).join('')
}

function tableLines(content: unknown): string[] {
  const rows = (content as { rows?: { cells?: unknown[] }[] })?.rows
  if (!Array.isArray(rows)) return []
  const out: string[] = []
  for (const row of rows) {
    const cells = Array.isArray(row?.cells) ? row.cells : []
    const texts = cells.map((cell) =>
      Array.isArray(cell)
        ? inlinesText(cell)
        : inlinesText((cell as { content?: unknown } | null)?.content),
    )
    out.push(`| ${texts.join(' | ')} |`)
  }
  return out
}

/** One block (and its children) as light Markdown lines. */
function blockLines(b: AnyBlock, indent: string, out: string[]): void {
  const c = b.content
  const props = b.props ?? {}
  const t = Array.isArray(c) ? inlinesText(c) : ''
  switch (b.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(props.level) || 1))
      out.push(`${indent}${'#'.repeat(level)} ${t}`)
      break
    }
    case 'bulletListItem':
      out.push(`${indent}- ${t}`)
      break
    case 'numberedListItem':
      out.push(`${indent}1. ${t}`)
      break
    case 'checkListItem':
      out.push(`${indent}- [${props.checked ? 'x' : ' '}] ${t}`)
      break
    case 'quote':
      out.push(`${indent}> ${t}`)
      break
    case 'callout':
      out.push(`${indent}> [!${String(props.type || 'note')}] ${t}`.trimEnd())
      break
    case 'pageEmbed':
      out.push(`${indent}[embedded page]`)
      break
    case 'linkEmbed':
      out.push(`${indent}[embed: ${String(props.url ?? '')}]`)
      break
    case 'pluginBlock':
      out.push(`${indent}[plugin block: ${String(props.pluginId ?? '')}]`)
      break
    case 'button':
      out.push(`${indent}[button: ${String(props.label ?? '').replace(/[\r\n]+/g, ' ')}]`)
      break
    case 'columnList': {
      // The same marker lines as read_page (docs/adr/2422-*), column blocks not indented: section text
      // given back to patch_section keeps the group (docs/adr/2424-*).
      const columns = Array.isArray(b.children) ? b.children : []
      out.push(`${indent}${columnsOpen(columns)}`)
      for (const col of columns) {
        out.push(`${indent}${COLUMN_MARK}`)
        for (const ch of Array.isArray(col.children) ? col.children : []) blockLines(ch, indent, out)
      }
      out.push(`${indent}${COLUMNS_CLOSE}`)
      return
    }
    case 'column':
      // only inside a columnList (above); a stray one shows its blocks in place
      for (const ch of Array.isArray(b.children) ? b.children : []) blockLines(ch, indent, out)
      return
    case 'codeBlock': {
      const lang = typeof props.language === 'string' && props.language !== 'text' ? props.language : ''
      out.push(`${indent}\`\`\`${lang}`)
      for (const line of t.split('\n')) out.push(`${indent}${line}`)
      out.push(`${indent}\`\`\``)
      break
    }
    case 'table':
      for (const line of tableLines(c)) out.push(`${indent}${line}`)
      break
    case 'image':
    case 'file':
    case 'video':
    case 'audio': {
      const label = String(props.caption || props.name || b.type)
      out.push(`${indent}[${b.type}: ${label}]`)
      break
    }
    default:
      if (t) out.push(`${indent}${t}`)
  }
  if (Array.isArray(b.children)) {
    for (const ch of b.children) blockLines(ch, `${indent}  `, out)
  }
}

/** Blocks as light Markdown (what find_context returns and the change feed diffs). */
export function blocksToLightMarkdown(blocks: AnyBlock[]): string {
  return lightMarkdownInside(blocks).trim()
}

/** The same as it stands in the middle of a section: spaces at its ends are kept there. */
export function lightMarkdownInside(blocks: AnyBlock[]): string {
  const out: string[] = []
  for (const b of blocks) blockLines(b, '', out)
  // Collapse runs of empty lines (empty paragraphs) to one
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

// ---------------------------------------------------------------------------
// anchors
// ---------------------------------------------------------------------------

export function slugify(s: string): string {
  const slug = s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  return slug || 'section'
}

function isEmptyBlock(b: AnyBlock): boolean {
  if (b.type !== 'paragraph') return false
  if (Array.isArray(b.children) && b.children.length) return false
  return !inlinesText(b.content).trim()
}

/** A section's version: sha1 of its heading path and body (also recomputed under an old heading path, docs/adr/2597-*). */
export function sectionVersion(path: string[], body: string): string {
  return createHash('sha1').update(path.join(PATH_SEP)).update('\n').update(body).digest('hex').slice(0, 12)
}

/** Top-level sections of a document (see the module comment). */
export function splitSections(blocks: AnyBlock[]): Section[] {
  const sections: Section[] = []
  const stack: { level: number; title: string; slug: string }[] = []
  const seen = new Map<string, number>()
  let cur: { anchor: string; blockId: string | null; path: string[]; level: number; start: number } = {
    anchor: INTRO_ANCHOR,
    blockId: null,
    path: [],
    level: 0,
    start: 0,
  }

  const close = (end: number) => {
    const bodyBlocks = blocks.slice(cur.anchor === INTRO_ANCHOR && cur.blockId === null && cur.level === 0 ? cur.start : cur.start + 1, end)
    if (cur.level === 0 && bodyBlocks.every(isEmptyBlock)) return // empty intro
    const text = blocksToLightMarkdown(bodyBlocks)
    sections.push({
      anchor: cur.anchor,
      blockId: cur.blockId,
      headingPath: cur.path,
      level: cur.level,
      start: cur.start,
      end,
      text,
      version: sectionVersion(cur.path, text),
      tokens: sectionTokens(text),
    })
  }

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.type !== 'heading') continue
    close(i)
    const level = Math.min(6, Math.max(1, Number(b.props?.level) || 1))
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    const title = inlinesText(b.content).trim()
    stack.push({ level, title, slug: slugify(title) })
    const base = stack.map((s) => s.slug).join('/')
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    cur = {
      anchor: n === 1 ? base : `${base}~${n}`,
      blockId: typeof b.id === 'string' ? b.id : null,
      path: stack.map((s) => s.title || 'Untitled'),
      level,
      start: i,
    }
  }
  close(blocks.length)
  return sections
}

// ---------------------------------------------------------------------------
// chunks
// ---------------------------------------------------------------------------

/** Space-separated bigrams of CJK runs longer than two characters ("주간회의" → "주간 간회 회의"). */
export function cjkBigrams(text: string): string {
  const grams = new Set<string>()
  let run = ''
  const flush = () => {
    if (run.length > 2) for (let i = 0; i + 2 <= run.length; i++) grams.add(run.slice(i, i + 2))
    run = ''
  }
  for (const ch of text) {
    if (isCjkCode(ch.charCodeAt(0))) run += ch
    else flush()
  }
  flush()
  return [...grams].join(' ')
}

/** A line that takes more than one part. */
const isGiant = (line: string) => estimateTokens(line) + 1 > MAX_CHUNK_TOKENS
/** ~4 chars per token for ASCII, 1 for CJK: a giant line is cut by a conservative character count. */
const PIECE = MAX_CHUNK_TOKENS
const splitsPair = (line: string, at: number) => /[\ud800-\udbff]/.test(line[at - 1] ?? '') && /[\udc00-\udfff]/.test(line[at] ?? '')

/** The pieces of a giant line, never through the middle of a character. */
function cutLine(line: string): string[] {
  const out: string[] = []
  for (let i = 0; i < line.length; ) {
    let end = i + PIECE
    if (splitsPair(line, end)) end--
    out.push(line.slice(i, end))
    i = end
  }
  return out
}

/** Split one section body into ≤ MAX_CHUNK_TOKENS parts at line boundaries (characters for a giant line). */
function splitBody(text: string): string[] {
  if (estimateTokens(text) <= MAX_CHUNK_TOKENS) return [text]
  const parts: string[] = []
  let buf: string[] = []
  let bufTokens = 0
  const push = () => {
    if (buf.length) parts.push(buf.join('\n'))
    buf = []
    bufTokens = 0
  }
  for (const line of text.split('\n')) {
    const lt = estimateTokens(line) + 1
    if (isGiant(line)) {
      push()
      parts.push(...cutLine(line))
      continue
    }
    if (bufTokens + lt > MAX_CHUNK_TOKENS) push()
    buf.push(line)
    bufTokens += lt
  }
  push()
  return parts
}

/** Characters that `joinParts` hashes at most, after the first try (about 50 ms). */
const MAX_JOIN_WORK = 8_000_000

/**
 * The body of a section from its index parts (docs/adr/2938-*). Between two parts stood a line break, or nothing when a
 * giant line was cut there. A piece of such a line is known by its length, but another line can have that length too:
 * the section's version tells which reading is the body. When none is (parts written before 2938 can have lost a
 * character on a cut, a page over MAX_CHUNKS_PER_PAGE its end), every part is taken for lines of its own.
 */
export function joinParts(parts: readonly string[], headingPath: string, version: string): string {
  const lines = parts.join('\n')
  const cuts = parts.flatMap((p, i) => {
    const next = parts[i + 1]
    return next !== undefined && !p.includes('\n') && (p.length === PIECE || (p.length === PIECE - 1 && /^[\ud800-\udbff]/.test(next))) ? [i] : []
  })
  if (!cuts.length) return lines
  const read = (breaks: number[]) => {
    const glued = new Set(cuts.filter((c) => !breaks.includes(c)))
    const text = parts.reduce((s, p, i) => s + (glued.has(i - 1) ? '' : '\n') + p)
    return sectionVersion([headingPath], text) === version ? text : null
  }
  let tries = 1 + Math.floor(MAX_JOIN_WORK / lines.length)
  // few line breaks are likelier than many
  const choose = (from: number, count: number, breaks: number[]): string | null => {
    if (count === 0) return tries-- > 0 ? read(breaks) : null
    for (let i = from; i <= cuts.length - count && tries > 0; i++) {
      const text = choose(i + 1, count - 1, [...breaks, cuts[i]])
      if (text !== null) return text
    }
    return null
  }
  for (let count = 0; count <= cuts.length && tries > 0; count++) {
    const text = choose(0, count, [])
    if (text !== null) return text
  }
  return lines
}

/**
 * Light text as the change log had it before docs/adr/2938-*: a line break at every cut of a giant line, also through
 * a character, whose halves the database then kept as U+FFFD. Null when the text has no giant line.
 */
export function asLoggedInPieces(text: string): string | null {
  const lines = text.split('\n')
  if (!lines.some(isGiant)) return null
  return lines
    .flatMap((l) => (isGiant(l) ? Array.from({ length: Math.ceil(l.length / PIECE) }, (_, i) => l.slice(i * PIECE, (i + 1) * PIECE)) : l))
    .map((l) => l.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd'))
    .join('\n')
}

/** A line that may be a piece of a longer one, in such a text. */
export const mayBePiece = (line: string) => line.length === PIECE

/** Token estimate of a section body as the index stores it: the sum over its parts. */
export function sectionTokens(text: string): number {
  let n = 0
  for (const part of splitBody(text)) n += estimateTokens(part)
  return n
}

function sha1(...parts: (string | number | null)[]): string {
  const h = createHash('sha1')
  for (const p of parts) h.update(String(p ?? '')).update('\u0000')
  return h.digest('base64')
}

export function joinPath(path: string[]): string {
  return path.join(PATH_SEP)
}

/** What the injection heuristics see of one chunk: the heading path on the first part, then the text. */
export function scanChunk(headingPath: string, part: number, text: string): string[] {
  return scanInjection(`${part === 0 ? headingPath : ''}\n${text}`)
}

/** page_chunks.hash of a row (the re-scan of flagged rows recomputes it the same way, chunkIndex.ts). */
export function chunkHash(
  r: { anchor: string; blockId: string | null; headingPath: string; level: number; part: number; text: string; sectionHash: string },
  suspicious: readonly string[],
): string {
  return sha1(r.anchor, r.blockId, r.headingPath, r.level, r.part, r.text, r.sectionHash, suspicious.join(','))
}

/** Sections → index rows (the whole document, bounded only by MAX_CHUNKS_PER_PAGE). */
export function chunkSections(sections: Section[]): Chunk[] {
  const chunks: Chunk[] = []
  for (const s of sections) {
    const headingPath = joinPath(s.headingPath)
    const parts = splitBody(s.text)
    for (let p = 0; p < parts.length; p++) {
      if (chunks.length >= MAX_CHUNKS_PER_PAGE) return chunks
      const text = parts[p]
      const grams = cjkBigrams(`${p === 0 ? headingPath : ''} ${text}`)
      const tokens = estimateTokens(text)
      const suspicious = scanChunk(headingPath, p, text)
      chunks.push({
        ord: chunks.length,
        anchor: s.anchor,
        blockId: s.blockId,
        headingPath,
        level: s.level,
        part: p,
        text,
        grams,
        tokens,
        suspicious,
        hash: chunkHash({ anchor: s.anchor, blockId: s.blockId, headingPath, level: s.level, part: p, text, sectionHash: s.version }, suspicious),
        sectionHash: s.version,
      })
    }
  }
  return chunks
}

export function chunkBlocks(blocks: AnyBlock[]): Chunk[] {
  return chunkSections(splitSections(blocks))
}

/**
 * Shortest suffix of each anchor (by `/` segments) that no other anchor of the same page equals or
 * ends with (docs/adr/1212-*): `00-요강/준비-사항/우리-팀-체크리스트` → `우리-팀-체크리스트` unless
 * another section of the page ends the same way. findSection resolves these suffixes, so they can be
 * passed to read_page(section=…) and patch_section like full anchors.
 */
export function shortAnchors(anchors: string[]): Map<string, string> {
  const uniq = [...new Set(anchors)]
  const out = new Map<string, string>()
  for (const a of uniq) {
    const segs = a.split('/')
    let short = a
    for (let k = 1; k < segs.length; k++) {
      const suffix = segs.slice(segs.length - k).join('/')
      const clash = uniq.some((o) => o !== a && (o === suffix || o.endsWith(`/${suffix}`)))
      if (!clash) {
        short = suffix
        break
      }
    }
    out.set(a, short)
  }
  return out
}

/** The last `segments` headings of a heading path string ("A › B › C", 1 → "C"). */
export function headingTail(headingPath: string, segments: number): string {
  if (!headingPath) return ''
  const parts = headingPath.split(PATH_SEP)
  return parts.slice(Math.max(0, parts.length - segments)).join(PATH_SEP)
}

/**
 * Resolve a section reference: exact anchor, a suffix of exactly one anchor (find_context's short
 * anchors), anchor without `~n`, heading block id, heading text or heading path ("A › B" / "A > B" /
 * "A/B"), case-insensitive. Returns null when nothing matches.
 */
export function findSection<T extends Pick<Section, 'anchor' | 'blockId' | 'headingPath'>>(sections: T[], ref: string): T | null {
  const r = ref.trim().replace(/^§/, '').replace(/^#/, '')
  if (!r) return null
  const exact = sections.find((s) => s.anchor === r || s.blockId === r)
  if (exact) return exact
  const lower = r.toLowerCase()
  // A short anchor as find_context prints it (docs/adr/1212-*): a suffix of exactly one anchor.
  const bySuffix = sections.filter((s) => s.anchor.toLowerCase().endsWith(`/${lower}`))
  if (bySuffix.length === 1 && !sections.some((s) => s.anchor.toLowerCase() === lower)) return bySuffix[0]
  const slugRef = r
    .split(/\s*(?:›|>|\/)\s*/)
    .map(slugify)
    .join('/')
  return (
    sections.find((s) => s.anchor.toLowerCase() === lower) ??
    sections.find((s) => s.anchor === slugRef) ??
    sections.find((s) => joinPath(s.headingPath).toLowerCase() === lower) ??
    sections.find((s) => (s.headingPath[s.headingPath.length - 1] ?? '').toLowerCase() === lower) ??
    sections.find((s) => s.anchor.endsWith(`/${slugRef}`) || s.anchor === slugRef.split('/').pop()) ??
    null
  )
}

export type SectionRefMatch<T> = { kind: 'exact'; section: T; byBlockId: boolean } | { kind: 'loose'; candidates: T[] } | { kind: 'none' }

/**
 * How `ref` names a section, for writes (docs/adr/1960-*). `exact`: the whole anchor, a heading
 * block id or the whole heading path — the section findSection returns. `loose`: only the end of
 * the path (a find_context short anchor, a heading text): every section that end fits, in page
 * order, where findSection takes the first. Same rules and order as findSection, so a loose ref
 * with one candidate is the section findSection returns.
 */
export function matchSectionRef<T extends Pick<Section, 'anchor' | 'blockId' | 'headingPath'>>(sections: T[], ref: string): SectionRefMatch<T> {
  const r = ref.trim().replace(/^§/, '').replace(/^#/, '')
  if (!r) return { kind: 'none' }
  const exact = sections.find((s) => s.anchor === r || s.blockId === r)
  if (exact) return { kind: 'exact', section: exact, byBlockId: exact.anchor !== r }
  const lower = r.toLowerCase()
  const slugRef = r
    .split(/\s*(?:›|>|\/)\s*/)
    .map(slugify)
    .join('/')
  const whole =
    sections.find((s) => s.anchor.toLowerCase() === lower) ??
    sections.find((s) => s.anchor === slugRef) ??
    sections.find((s) => joinPath(s.headingPath).toLowerCase() === lower)
  if (whole) return { kind: 'exact', section: whole, byBlockId: false }
  const stages: ((s: T) => boolean)[] = [
    (s) => s.anchor.toLowerCase().endsWith(`/${lower}`),
    (s) => (s.headingPath[s.headingPath.length - 1] ?? '').toLowerCase() === lower,
    (s) => s.anchor.endsWith(`/${slugRef}`) || s.anchor === slugRef.split('/').pop(),
  ]
  for (const fits of stages) {
    const candidates = sections.filter(fits)
    if (candidates.length) return { kind: 'loose', candidates }
  }
  return { kind: 'none' }
}

/** The anchor forms a loose ref stands for (lowercase as written, and slugged), for matching old anchors. */
export function refNameForms(ref: string): string[] {
  const r = ref.trim().replace(/^§/, '').replace(/^#/, '')
  if (!r) return []
  const slug = r
    .split(/\s*(?:›|>|\/)\s*/)
    .map(slugify)
    .join('/')
  return [...new Set([r.toLowerCase(), slug.toLowerCase()])]
}
