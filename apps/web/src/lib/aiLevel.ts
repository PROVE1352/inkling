import { AI_RULE_DEFAULT, aiRuleMeet } from '@inkling/shared'
import type { AiRule, PageAiMark, PageMetaDTO } from '@inkling/shared'

// What AI connections may do on a page, read from the page list (docs/adr/2760-*). The server decides; this is for
// marks, questions and what a dialog starts with.

/**
 * Every limit on the way up counts, unless a person opened a page further than what is above it (docs/adr/2768-*).
 * A hidden page anywhere above hides it.
 */
export function effectiveAi(byId: Map<string, PageMetaDTO>, id: string | null): PageAiMark {
  let rule: AiRule = AI_RULE_DEFAULT
  let counting = true
  const seen = new Set<string>()
  for (let cur = id; cur && !seen.has(cur); cur = byId.get(cur)?.parentId ?? null) {
    seen.add(cur)
    const ai = byId.get(cur)?.ai
    if (!ai) continue
    if (ai.level === 'none') return ai
    if (counting) rule = aiRuleMeet(rule, { level: ai.level, format: ai.format, headings: null })
    if (ai.opens) counting = false
  }
  return { level: rule.level, format: rule.format }
}

export const sameMark = (a?: PageAiMark, b?: PageAiMark) => a?.level === b?.level && a?.format === b?.format

/** The siblings under the divider of `headId`, itself included, in the list's order. */
export function sectionPages(list: PageMetaDTO[], headId: string): PageMetaDTO[] {
  const from = list.findIndex((p) => p.id === headId)
  if (from < 0) return []
  let to = from + 1
  while (to < list.length && !list[to].dividerBefore) to++
  return list.slice(from, to)
}

/** Would a new line above this page cut a section an admin opened further than its place? What comes after the line closes then. */
export function cutsOpened(list: PageMetaDTO[], id: string): boolean {
  let head: PageMetaDTO | undefined
  for (const p of list) {
    if (p.id === id) return !p.dividerBefore && !!head?.aiSection?.opens
    if (p.dividerBefore) head = p
  }
  return false
}

/**
 * Pages that had the level of a section and, in `list` as it is now, stand in one with another level (or none):
 * they keep the old one until a person says otherwise.
 */
export function leftBehind(before: PageMetaDTO[], list: PageMetaDTO[], level: PageAiMark): PageMetaDTO[] {
  const above = new Map<string, PageAiMark | undefined>()
  let section: PageAiMark | undefined
  for (const p of list) {
    if (p.dividerBefore) section = p.aiSection
    above.set(p.id, section)
  }
  return before.filter((p) => sameMark(p.ai, level) && !sameMark(above.get(p.id), level))
}

/** Which of the pages about to move have a limit now: only those can be opened by a move. */
export function limitedPages(pages: PageMetaDTO[] | undefined, ids: string[]): string[] {
  if (!pages?.some((p) => p.ai)) return []
  const byId = new Map(pages.map((p) => [p.id, p]))
  return ids.filter((id) => effectiveAi(byId, id).level !== 'edit')
}
