import { sql } from 'drizzle-orm'
import { db } from '../db/index'
import { estimateTokens } from './tokens'

/**
 * Long pages answer read_page with their outline first (docs/adr/2640-*).
 *
 * A whole read of a long page costs its full text once and then stays in the model's context for
 * the rest of the session, and most reads look for one thing. So `read_page(pageId)` of a document
 * whose outline makes a real choice possible returns the outline and says how to get the text; the
 * whole body comes with `full=true` (or any `maxChars`, which older sessions know).
 *
 * Everything here is a pure function of the outline (the sections and their token estimates), so the
 * same document always gets the same answer (docs/adr/0937-*).
 */
export const outlineFirstMode = {
  /** Off in the bench's "before" runs. */
  enabled: true,
  /** Bodies up to this many estimated tokens always come whole. */
  minTokens: 6_000,
  /** Above this the outline comes even when it hardly narrows the choice. */
  alwaysTokens: 20_000,
}

/** What a second call costs besides its text: the arguments the model writes and the answer's header. */
export const SECOND_CALL_TOKENS = 150
/** Tokens of outline lines printed without being asked for; longer outlines are folded. */
export const AUTO_OUTLINE_TOKENS = 1_200
/** The same for one page of a read_pages answer. */
export const READ_PAGES_OUTLINE_TOKENS = 600

/** Bodies from this size say how to read them again for one line (docs/adr/2642-*). */
export const KNOWN_HINT_TOKENS = 1_500

export interface OutlineSec {
  anchor: string
  headingPath: string
  level?: number
  tokens: number
  version: string
}

const LINE_OVERHEAD = 11 // "- § ~123 tok v=0123456789ab"

/** Tokens of the outline as it would be printed (folded ones stop at the budget). */
export function outlineCost(sections: Pick<OutlineSec, 'anchor'>[]): number {
  let n = 60
  for (const s of sections) n += LINE_OVERHEAD + estimateTokens(s.anchor)
  return Math.min(n, AUTO_OUTLINE_TOKENS + 60)
}

/**
 * Whether a read of this page answers with the outline: only when the outline, a second call and the
 * section a random piece of the text sits in (Σt²/Σt) together cost at most half of the body. A page
 * without headings, or with nearly everything under one, therefore comes whole as before, up to
 * `alwaysTokens`.
 */
export function outlineFirst(sections: Pick<OutlineSec, 'anchor' | 'tokens'>[]): boolean {
  if (!outlineFirstMode.enabled) return false
  const total = sections.reduce((n, s) => n + s.tokens, 0)
  if (total <= outlineFirstMode.minTokens) return false
  if (total > outlineFirstMode.alwaysTokens) return true
  const typical = sections.reduce((n, s) => n + s.tokens * s.tokens, 0) / total
  return outlineCost(sections) + SECOND_CALL_TOKENS + typical <= total / 2
}

/** Tokens of the page in the section index (0 when it has none): only decides which read runs first. */
export async function indexedTokens(pageId: string): Promise<number> {
  const rows = (await db.execute(sql`SELECT coalesce(sum(token_estimate), 0)::int AS n FROM page_chunks WHERE page_id = ${pageId}`)) as unknown as { n: number }[]
  return rows[0]?.n ?? 0
}

/** Index rows may trail the document, and body and section estimates differ a little: look from half. */
export const mayBeLong = (tokens: number) => outlineFirstMode.enabled && tokens >= outlineFirstMode.minTokens / 2

/**
 * The outline lines of an unasked outline: as they are when they fit AUTO_OUTLINE_TOKENS, else the
 * deepest heading level that fits, with what is folded under a line counted on it, else the first
 * and last lines (a log keeps its newest entries at one end).
 */
export function foldOutline(sections: OutlineSec[], lines: string[], max = AUTO_OUTLINE_TOKENS): { lines: string[]; folded: number } {
  const cost = (xs: string[]) => xs.reduce((n, l) => n + estimateTokens(l) + 1, 0)
  if (cost(lines) <= max) return { lines, folded: 0 }
  const levels = [...new Set(sections.map((s) => s.level ?? 1))].sort((a, b) => b - a)
  let best: string[] | null = null
  let last: string[] = lines
  for (const keep of levels.slice(1)) {
    const out: string[] = []
    let hidden = 0
    let hiddenTokens = 0
    const flush = () => {
      if (hidden && out.length) out[out.length - 1] += ` (+${hidden} under it, ~${hiddenTokens} tok)`
      hidden = 0
      hiddenTokens = 0
    }
    sections.forEach((s, i) => {
      if ((s.level ?? 1) > keep && out.length) {
        hidden++
        hiddenTokens += s.tokens
        return
      }
      flush()
      out.push(lines[i])
    })
    flush()
    last = out
    if (cost(out) <= max) {
      best = out
      break
    }
  }
  if (best) return { lines: best, folded: lines.length - best.length }
  // even the top level is too long: both ends
  const half = Math.floor(max / 2)
  const take = (xs: string[]) => {
    const got: string[] = []
    let n = 0
    for (const l of xs) {
      n += estimateTokens(l) + 1
      if (n > half) break
      got.push(l)
    }
    return got
  }
  const head = take(last)
  const tail = take([...last.slice(head.length)].reverse()).reverse()
  const cut = last.length - head.length - tail.length
  return { lines: [...head, `… ${cut} more lines …`, ...tail], folded: lines.length - head.length - tail.length }
}

/** The line that says what this answer is and how to get the text. */
export function outlineFirstLine(sections: number, folded: number): string {
  const how = sections > 1 ? 'Text: section="§a", several "§a §b", "§a/*" with all under it. Everything: full=true.' : 'It has no headings to pick from: find_context finds a passage, maxChars=N reads the start, full=true everything.'
  return `Long page: this is its outline, not the text. ${how}${folded ? ` All ${sections} lines: outline=true.` : ''}`
}
