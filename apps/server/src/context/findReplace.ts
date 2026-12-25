import { sanitizeInvisible } from '../mcpTools/trust'
import { mapBlockInlines, markdownToBlocks } from '../md/convert'
import type { AnyBlock, StyledText } from '../md/convert'
import { resolveMovedSection } from './sectionMoves'
import { readSection, readSectionBlocks } from './sectionSource'

/**
 * Find and replace inside one section (docs/adr/2881-*): the caller sends the text to change and the
 * new text instead of the whole section. The text found is the check that the caller saw what it
 * changes, so it must stand in the section exactly once; otherwise nothing is written and the caller
 * gets the places that come closest, as they are written now.
 *
 * The place is looked for in the Markdown that read_page prints, and the result goes through the
 * ordinary section replace, so locks, review rules, versions and untouched blocks behave as for any
 * other edit. That Markdown is printed without escapes: a paragraph `1. *x*` typed as plain text would
 * read back as a list item in italics. So plain text inside one run of text is changed in the block
 * itself, and only edits that touch formatting go through Markdown.
 */

export type FindResult =
  | { ok: true; markdown: string }
  /** `near`: count 0 = the closest lines; count > 1 = the first places, with what stands around them. */
  | { ok: false; count: number; near: string[] }

const MAX_NEAR = 3
const NEAR_CHARS = 240

export function replaceOnce(markdown: string, find: string, replacement: string): FindResult {
  let spots = occurrences(markdown, find)
  // `a\|b` in a table is a|b, `snake\_case` is how some agents write snake_case, hidden characters are not seen
  if (!spots.length) spots = looseOccurrences(markdown, find)
  if (spots.length === 1) {
    const [from, to] = spots[0]
    return { ok: true, markdown: markdown.slice(0, from) + replacement + markdown.slice(to) }
  }
  return { ok: false, count: spots.length, near: spots.length ? spots.slice(0, MAX_NEAR).map(([a, b]) => around(markdown, a, b)) : closest(markdown, find) }
}

type Span = [from: number, to: number]

/** Every place, overlapping ones too: "aa" stands twice in "aaa". */
function occurrences(text: string, find: string): Span[] {
  const out: Span[] = []
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + 1)) out.push([i, i + find.length])
  return out
}

const ESCAPABLE = /[!-/:-@[-`{-~]/
/** A hidden character the way sanitizeInvisible prints it. */
const SHOWN_HIDDEN = /^\\u[0-9A-F]{4}/

/** The text without escaping backslashes and hidden characters, and where each character came from. */
function plain(text: string, asPrinted: boolean): { text: string; at: number[] } {
  let out = ''
  const at: number[] = []
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') {
      if (asPrinted) {
        const m = SHOWN_HIDDEN.exec(text.slice(i, i + 6))
        if (m && sanitizeInvisible(String.fromCharCode(parseInt(m[0].slice(2), 16))).hidden) {
          i += 5
          continue
        }
      }
      if (i + 1 < text.length && ESCAPABLE.test(text[i + 1])) continue
    }
    if ((c > '~' || c < ' ') && sanitizeInvisible(c).hidden) continue
    out += c
    at.push(i)
  }
  at.push(text.length)
  return { text: out, at }
}

function looseOccurrences(text: string, find: string): Span[] {
  const p = plain(text, false)
  const f = plain(find, true).text
  if (!f.trim()) return []
  return occurrences(p.text, f).map(([a, b]) => [p.at[a], p.at[b - 1] + 1])
}

function cut(s: string): string {
  return s.length > NEAR_CHARS ? `${s.slice(0, NEAR_CHARS)}…` : s
}

/** The line(s) of a place, or a window around it when they are long. */
function around(text: string, from: number, to: number): string {
  const start = text.lastIndexOf('\n', from - 1) + 1
  const nl = text.indexOf('\n', to)
  const end = nl < 0 ? text.length : nl
  if (end - start <= NEAR_CHARS) return text.slice(start, end)
  const a = Math.max(start, from - 60)
  const b = Math.min(end, Math.max(a + 160, to + 60))
  return `${a > start ? '…' : ''}${cut(text.slice(a, b))}${b < end ? '…' : ''}`
}

/** What two spellings of the same words share: letters and digits, single spaces. */
const words = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1)
  return m
}

/** How much of `want` stands in `line`, 0 to 1. */
function share(want: Map<string, number>, total: number, line: string): number {
  let hit = 0
  for (const [g, n] of bigrams(line)) hit += Math.min(n, want.get(g) ?? 0)
  return hit / total
}

/** The lines (as many together as `find` has) that hold most of it. */
function closest(markdown: string, find: string): string[] {
  const want = bigrams(words(find.slice(0, 1_000)))
  const total = [...want.values()].reduce((a, b) => a + b, 0)
  if (!total) return []
  const lines = markdown.split('\n').slice(0, 5_000)
  const n = Math.min(find.trim().split('\n').length, 8)
  const scored: { at: number; score: number; text: string }[] = []
  for (let i = 0; i + 1 <= lines.length; i++) {
    if (!lines[i].trim()) continue
    const text = lines.slice(i, i + n).join('\n').trimEnd()
    const score = share(want, total, words(text.slice(0, 4_000)))
    if (score >= 0.5) scored.push({ at: i, score, text })
  }
  scored.sort((a, b) => b.score - a.score || a.at - b.at)
  const out: typeof scored = []
  for (const s of scored) {
    if (out.length === MAX_NEAR || s.score < scored[0].score - 0.25) break
    if (out.every((o) => Math.abs(o.at - s.at) >= n)) out.push(s)
  }
  return out.map((s) => bestPart(s.text, want, total))
}

/** A long line is a paragraph: the part of it that fits best. */
function bestPart(text: string, want: Map<string, number>, total: number): string {
  if (text.length <= NEAR_CHARS) return text
  let best = 0
  let score = -1
  for (let i = 0; i < text.length; i += 80) {
    const s = share(want, total, words(text.slice(i, i + NEAR_CHARS)))
    if (s > score) [best, score] = [i, s]
  }
  return `${best ? '…' : ''}${text.slice(best, best + NEAR_CHARS)}${best + NEAR_CHARS < text.length ? '…' : ''}`
}

// ---------------------------------------------------------------------------
// on a page
// ---------------------------------------------------------------------------

export interface FindEdit {
  markdown: string
  mode: string
  baseVersion?: string
  find?: string
}

/** `blocks`: the section with the change in it, where Markdown would say less (used instead of `markdown`). */
export type Folded<T> = T & { blocks?: AnyBlock[] }

/** Where a text to change was not found once, for the answer. */
export interface FindMiss {
  anchor: string
  version: string
  count: number
  near: string[]
  message: string
}

/** Is this Markdown just its own text? */
async function isPlain(markdown: string): Promise<boolean> {
  const want = markdown.trim()
  if (!want) return true
  if (want.includes('\n')) return false
  const [b, ...more] = await markdownToBlocks(want, () => null)
  const [run, ...runs] = (Array.isArray(b?.content) ? b.content : []) as StyledText[]
  return !more.length && !runs.length && b?.type === 'paragraph' && run?.type === 'text' && run.text === want && !Object.keys(run.styles ?? {}).length
}

/** The blocks with the text changed inside the one run of text that holds it (links are left to Markdown), or null. */
export async function replaceInRun(blocks: AnyBlock[], find: string, replacement: string): Promise<AnyBlock[] | null> {
  if (!(await isPlain(replacement))) return null
  const copy = structuredClone(blocks)
  let count = 0
  mapBlockInlines(copy, (inlines) =>
    inlines.map((inl) => {
      if (inl.type !== 'text' || typeof inl.text !== 'string') return inl
      const spots = occurrences(inl.text, find)
      count += spots.length
      return spots.length === 1 ? { ...inl, text: inl.text.slice(0, spots[0][0]) + replacement + inl.text.slice(spots[0][1]) } : inl
    }),
  )
  return count === 1 ? copy : null
}

/** The section `ref` names now, an old anchor followed (docs/adr/1501-*); null when there is none (the write itself says so). */
async function sectionNow(pageId: string, ref: string) {
  const r = await readSection(pageId, ref)
  if (r.found) return r
  const moved = await resolveMovedSection(pageId, ref, r.sections.map((s) => s.anchor))
  if (moved.status !== 'moved') return null
  const m = await readSection(pageId, moved.anchor)
  return m.found ? m : null
}

/**
 * Edits with `find` as whole-section replaces on the version they were computed from; other edits as
 * they are. Several finds in one section become one replace, applied in order. `at[i]` is the first
 * given edit that `edits[i]` stands for, `seen[i]` the version its text was made from (null: not a find).
 */
export async function foldFinds<T extends FindEdit>(pageId: string, given: T[], refs: string[]): Promise<{ edits: Folded<T>[]; refs: string[]; at: number[]; seen: (string | null)[]; misses: (FindMiss & { index: number })[] }> {
  const out = { edits: [] as Folded<T>[], refs: [] as string[], at: [] as number[], seen: [] as (string | null)[], misses: [] as (FindMiss & { index: number })[] }
  const open = new Map<string, { edit: Folded<T>; version: string }>()
  for (const [index, e] of given.entries()) {
    const now = e.find === undefined ? null : await sectionNow(pageId, refs[index])
    if (!now) {
      // no such section: the write says so. A version that fits nothing keeps the bare new text out of a section made meanwhile.
      out.edits.push(e.find === undefined ? e : { ...e, find: undefined, baseVersion: 'none' })
      out.refs.push(refs[index])
      out.at.push(index)
      out.seen.push(null)
      continue
    }
    const { anchor, version } = now.section
    const cur = open.get(anchor)
    const r = replaceOnce(cur?.edit.markdown ?? now.markdown, e.find!, e.markdown)
    if (!r.ok) {
      const message = r.count ? `the text to find is in §${anchor} ${r.count} times; add words around it so that one place fits` : `the text to find is not in §${anchor} as it is now`
      out.misses.push({ index, anchor, version, count: r.count, near: r.near, message })
      continue
    }
    let blocks = cur?.edit.blocks
    if (!cur) {
      const live = await readSectionBlocks(pageId, anchor)
      if (live.found && live.section.version === version) blocks = live.blocks
    }
    blocks = (blocks && (await replaceInRun(blocks, e.find!, e.markdown))) ?? undefined
    // a version that was given and is not the current one stays, so that the write refuses it
    const base = e.baseVersion && e.baseVersion !== version ? e.baseVersion : (cur?.edit.baseVersion ?? version)
    if (cur) {
      cur.edit.markdown = r.markdown
      cur.edit.blocks = blocks
      cur.edit.baseVersion = base
      continue
    }
    const edit: Folded<T> = { ...e, markdown: r.markdown, blocks, baseVersion: base, find: undefined }
    open.set(anchor, { edit, version })
    out.edits.push(edit)
    out.refs.push(refs[index])
    out.at.push(index)
    out.seen.push(version)
  }
  return out
}

/** `find` goes with one mode only; a delete that ignored it would remove the whole section. */
export const findModeOk = (e: { find?: string; mode: string }) => e.find === undefined || e.mode === 'replace'
export const FIND_MODE = 'find goes with mode=replace: markdown is the new text, empty to remove it'

/** A tool's edit that names a text: what is wrong with its other arguments, else null. */
export function findArgsProblem(e: { find?: string; mode: string; markdown?: string }): string | null {
  if (e.find === undefined) return null
  if (!e.find) return 'find is empty'
  if (!findModeOk(e)) return FIND_MODE
  if (e.markdown === undefined) return 'markdown is missing: the new text, or "" to remove the text found'
  return null
}

/** What to do about a text that was not found once. */
export const FIND_HINT = 'Copy the text as shown here (Markdown, marks included), or replace the section with its baseVersion.'
