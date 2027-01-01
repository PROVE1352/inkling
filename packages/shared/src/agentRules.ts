import { z } from 'zod'

// ---------------------------------------------------------------------------
// Rules learned from corrections (docs/adr/3225-*, 3226-*)
// ---------------------------------------------------------------------------

/** A rule is one or two sentences; what needs more is a page of instructions. */
export const RULE_MAX_CHARS = 600
/** Words of a person an agent quotes with its rule. */
export const RULE_SAID_MAX_CHARS = 300
/** Fewer loads than this say nothing yet of how often a correction comes again. */
export const RULE_KNOWN_LOADS = 5

/** Sentences of one proposal shown at once; the next come as these are decided on. */
export const RULES_SHOWN = 20

/** Whose AIs are kept from a page, and so from a rule that hangs on it: `some` = those of people who may not see it, `nobody` = it is hidden from AI. */
export type RuleReach = 'some' | 'nobody'

/** `pageId` null: the whole workspace. Else the page and everything under it. */
export interface RuleScopeDTO {
  pageId: string | null
  title: string
  /** Absent: every AI that may be given rules here. */
  reach?: RuleReach
}

interface RuleFrom {
  text: string
  /** What the person said, as the agent wrote it down. */
  said: string | null
  /** The goal it was learned on. */
  goal: { id: string; title: string } | null
  /** Because of that goal. Absent: nothing there keeps an AI from it. */
  reach?: RuleReach
  /** Whose AI proposed it, and the name of the app. */
  person: string | null
  client: string
}

export interface RuleCandidateDTO extends RuleFrom {
  suggestionId: string
  /** Which of the sentences of the suggestion. */
  item: number
  /** The page of instructions it was suggested on. */
  page: { id: string; title: string }
  at: string
  /** The narrowest first, which is the one that is taken when nobody chooses; the whole workspace last. */
  scopes: RuleScopeDTO[]
  /** The sentence looks like an order to an AI, or its agent had read such text. */
  suspicious?: true
}

export interface AgentRuleDTO extends RuleFrom {
  id: string
  on: boolean
  scope: RuleScopeDTO
  scopes: RuleScopeDTO[]
  approvedBy: string | null
  approvedAt: string
  offAt: string | null
  /** The goal it was learned on is not as it was when the rule was approved, or looked at last. */
  check: boolean
  /** AIs it was given to, each once a day. */
  loads: number
  /** Later proposals a person said are this rule again. */
  repeats: number
}

export interface AgentRulesDTO {
  /** There is a page of instructions, so an agent has where to propose. */
  hasPage: boolean
  canDecide: boolean
  candidates: RuleCandidateDTO[]
  /** Sentences of long proposals that are not among the candidates yet (RULES_SHOWN). */
  more: number
  rules: AgentRuleDTO[]
  /** Of the rules in use here that the reader sees. */
  size: { lines: number; bytes: number }
  limits: { lines: number; bytes: number }
}

export const decideRuleSchema = z
  .object({
    suggestionId: z.uuid().toLowerCase(),
    item: z.number().int().min(0).max(99_999),
    decision: z.enum(['approve', 'drop', 'same']),
    /** approve: the sentence as the person wants it; absent = as it was proposed. */
    text: z.string().trim().min(1).max(RULE_MAX_CHARS).optional(),
    /** approve: absent = the narrowest. */
    scopePageId: z.uuid().toLowerCase().nullable().optional(),
    /** same: the rule it is again. */
    ruleId: z.uuid().toLowerCase().optional(),
  })
  .strict()
  .refine((d) => d.decision !== 'same' || !!d.ruleId, { message: 'ruleId is needed' })
export type DecideRuleInput = z.infer<typeof decideRuleSchema>

export const updateRuleSchema = z
  .object({
    on: z.boolean().optional(),
    scopePageId: z.uuid().toLowerCase().nullable().optional(),
    /** The person looked at what changed and keeps the rule. */
    checked: z.literal(true).optional(),
  })
  .strict()
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>

/** What a person cannot see in a sentence they approve: format and control characters, fillers that look like nothing, variation selectors. */
const UNSEEN = /[\p{Cc}\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu
/** U+FEFF is a space to a pattern and nothing to an eye. */
const SPACES = /(?:[^\S\uFEFF]|\u0085)+/g
/** Emoji need these: a selector, a joiner, or both, once. */
const JOINS = /[\uFE0E\uFE0F\u200D]+/g

/** One line, as it is read. */
export function seenText(s: string): string {
  return s
    .replace(SPACES, ' ')
    .replace(JOINS, (m) => (/^(?:[\uFE0E\uFE0F]\u200D?|\u200D)$/.test(m) ? m : m[0]))
    .replace(UNSEEN, (c) => (/[\uFE0E\uFE0F\u200D]/.test(c) ? c : ''))
    .trim()
}

/**
 * The rules of a suggestion: a line each, and under it, as a quote, what the person said. Bullets and headings are dressing; code, tables and comments are
 * no sentences. As a person sees them (`seenText`); `unseen`: something was in there that is not seen.
 */
export function rulesIn(markdown: string): { text: string; said: string | null; unseen?: true }[] {
  const cut = (s: string, max: number) => ([...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s)
  const out: { text: string; said: string[] }[] = []
  let fence = ''
  for (const raw of markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/[\u0085\u2028\u2029]/g, ' ').split('\n')) {
    const line = raw.trim()
    const mark = /^(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = ''
      continue
    }
    if (mark) {
      fence = mark[1]
      continue
    }
    if (!line || /^(#{1,6}\s|\||(?:[-*_]\s*){3,}$)/.test(line)) continue
    const quote = /^(?:[-*+]\s+|\d+[.)]\s+)?>\s?(.*)$/.exec(line)
    if (quote) {
      if (quote[1].trim()) out.at(-1)?.said.push(quote[1].trim())
      continue
    }
    const text = line.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?/i, '').trim()
    if (seenText(text)) out.push({ text, said: [] })
  }
  return out.map((r) => {
    const [text, said] = [seenText(r.text), seenText(r.said.join(' '))]
    const unseen = text !== r.text.replace(SPACES, ' ') || said !== r.said.join(' ').replace(SPACES, ' ').trim()
    return { text: cut(text, RULE_MAX_CHARS), said: said ? cut(said, RULE_SAID_MAX_CHARS) : null, ...(unseen ? { unseen: true as const } : {}) }
  })
}
