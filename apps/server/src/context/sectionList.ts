import type { Section } from './chunker'
import { findSection } from './chunker'

/**
 * Section references that name several sections (docs/adr/2641-*):
 *
 *   `§a §b`   the sections a and b (each token starts with §, as an outline prints anchors)
 *   `§a/*`    a and every section under its heading
 *
 * Anything else ("setup/backups", a heading text, "A › B") is one reference and keeps its meaning:
 * `parseSectionList` returns null for it. A heading that really reads "§12 §13" still works, because
 * a list none of whose tokens names a section is tried as one reference by the caller.
 */

/** Tokens of a list reference, or null when `ref` is a single reference. */
export function parseSectionList(ref: string): string[] | null {
  const tokens = ref.trim().split(/[\s,]+/).filter(Boolean)
  if (!tokens.length) return null
  if (tokens.length === 1) return tokens[0].endsWith('/*') ? tokens : null
  return tokens.every((t) => t.startsWith('§')) ? [...new Set(tokens)] : null
}

type Sec = Pick<Section, 'anchor' | 'blockId' | 'headingPath' | 'level'>

/** `s` and the sections under its heading (deeper levels up to the next heading of its level). */
export function withSubsections<T extends Sec>(sections: T[], s: T): T[] {
  const at = sections.indexOf(s)
  if (s.level === 0) return [s] // the text before the first heading has nothing under it
  let end = at + 1
  while (end < sections.length && sections[end].level > s.level) end++
  return sections.slice(at, end)
}

/** The sections a list names, once each in document order, and the tokens that name none. */
export function expandSectionList<T extends Sec>(
  sections: T[],
  tokens: string[],
  /** Where a token that names no current section went (a renamed heading), or null. */
  moved: Map<string, string> = new Map(),
): { picked: T[]; missing: string[] } {
  const want = new Set<T>()
  const missing: string[] = []
  for (const t of tokens) {
    const under = t.endsWith('/*')
    const name = under ? t.slice(0, -2) : t
    const s = findSection(sections, name) ?? (moved.has(t) ? findSection(sections, moved.get(t)!) : null)
    if (!s) missing.push(t)
    else for (const x of under ? withSubsections(sections, s) : [s]) want.add(x)
  }
  return { picked: sections.filter((s) => want.has(s)), missing }
}
