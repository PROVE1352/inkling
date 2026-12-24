import { createHash } from 'node:crypto'
import type { SectionChange } from './sectionChanges'

/**
 * Where a changed section sits in its page, by heading block ids (docs/adr/2600-*, 2601-*). Pure.
 *
 * page_changes names sections by anchor and heading path, which both change when a heading (or one
 * above it) is renamed. A consumer that follows ONE section — a webhook tied to it — needs the ids
 * of the heading blocks: the section's own and those of the headings it is under. They are only
 * known while the section lists of an index pass are at hand, so they travel with the logged change.
 */

export interface LineageSection {
  anchor: string
  headingPath: string
  blockId: string | null
  /** Heading level; 0 for the text above the first heading. */
  level?: number
}

/** Position of one section change; stored in the outbox row of the pass, so the names are short. */
export interface ChangeWhere {
  /** Heading block of the section (null: the text above the first heading). */
  b: string | null
  /** Its heading block before, when the section was matched to one with another block. */
  p?: string
  /** Heading blocks above it, before and after the change. */
  up: string[]
  /** The heading's own text. */
  t: string
  /** Digest of heading text and body before / after; null = the section did not exist. */
  h0: string | null
  h1: string | null
}

const SEP = ' › '

interface Placed {
  b: string | null
  up: string[]
  t: string
}

/** Per anchor: heading block, the heading blocks above it (nearest first), own heading text. */
function placed(sections: LineageSection[]): Map<string, Placed> {
  const out = new Map<string, Placed>()
  const stack: { level: number; block: string | null; path: string }[] = []
  for (const s of sections) {
    const level = s.level ?? (s.headingPath ? s.headingPath.split(SEP).length : 0)
    if (level === 0) {
      out.set(s.anchor, { b: s.blockId, up: [], t: '' })
      continue
    }
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    const parent = stack[stack.length - 1]
    const prefix = parent ? parent.path + SEP : ''
    const t = s.headingPath.startsWith(prefix) ? s.headingPath.slice(prefix.length) : s.headingPath
    out.set(s.anchor, { b: s.blockId, up: stack.map((x) => x.block).filter((b): b is string => !!b).reverse(), t })
    stack.push({ level, block: s.blockId, path: s.headingPath })
  }
  return out
}

/** 16 hex digits of sha1: enough to tell "edited back" within one batch. */
function digest(p: Placed, body: string): string {
  return createHash('sha1').update(p.t).update('\0').update(body).digest('hex').slice(0, 16)
}

/**
 * The position of each change, in the order of `changes`; null when neither the heading's text nor
 * the body changed: a move, or a new anchor because a heading above it was renamed.
 */
export function changeWheres(before: LineageSection[], after: LineageSection[], changes: SectionChange[]): (ChangeWhere | null)[] {
  if (changes.length === 0) return []
  const old = placed(before)
  const now = placed(after)
  return changes.map((c) => {
    if (c.kind === 'moved') return null
    const o = c.kind === 'added' ? undefined : old.get(c.prevAnchor ?? c.anchor)
    const n = c.kind === 'removed' ? undefined : now.get(c.anchor)
    const at = n ?? o
    if (!at) return null
    const h0 = o ? digest(o, c.before ?? '') : null
    const h1 = n ? digest(n, c.after ?? '') : null
    if (h0 === h1) return null
    const where: ChangeWhere = { b: at.b, up: o && n ? [...new Set([...n.up, ...o.up])] : at.up, t: at.t, h0, h1 }
    if (n && o?.b && o.b !== n.b) where.p = o.b
    return where
  })
}
