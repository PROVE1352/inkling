import { z } from 'zod'

/**
 * What AI connections (every bearer request: MCP, API tokens, inklingctl, vault sync) may do on a page
 * and everything under it (docs/adr/2760-*). Browser sessions are never affected.
 *
 *   none     not visible: the page answers like one that does not exist
 *   read     read only (no comments)
 *   append   read, comment, and add: new subpages, and text at the end of the page
 *   suggest  read, comment, and leave suggestions a person accepts
 *   edit     everything the connected person may do (the default)
 */
export const AI_LEVELS = ['none', 'read', 'append', 'suggest', 'edit'] as const
export type AiLevel = (typeof AI_LEVELS)[number]

/** What may be added at level 'append'. */
export const AI_FORMATS = ['free', 'dated', 'list', 'template'] as const
export type AiFormat = (typeof AI_FORMATS)[number]

export interface AiHeading {
  level: number
  text: string
}

/** A level with its format, as stored and compared. */
export interface AiRule {
  level: AiLevel
  format: AiFormat
  headings: AiHeading[] | null
}

export const AI_RULE_DEFAULT: AiRule = { level: 'edit', format: 'free', headings: null }

/** What a level allows, as a set: two levels are compared by these, never by their order. */
export const AI_LEVEL_RIGHTS: Record<AiLevel, readonly ('see' | 'comment' | 'append' | 'suggest' | 'edit')[]> = {
  none: [],
  read: ['see'],
  append: ['see', 'comment', 'append'],
  suggest: ['see', 'comment', 'suggest'],
  edit: ['see', 'comment', 'append', 'suggest', 'edit'],
}

const headingKey = (h: AiHeading[] | null) => JSON.stringify(h?.map((x) => [x.level, x.text]) ?? null) // not by key order: the database has its own
const sameHeadings = (a: AiHeading[] | null, b: AiHeading[] | null) => headingKey(a) === headingKey(b)

/** Does `next` allow anything `prev` does not? (append and suggest each allow something the other does not.) */
export function aiRuleWidens(prev: AiRule, next: AiRule): boolean {
  const had = new Set(AI_LEVEL_RIGHTS[prev.level])
  if (AI_LEVEL_RIGHTS[next.level].some((r) => !had.has(r))) return true
  if (prev.level !== 'append' || next.level !== 'append') return false
  if (prev.format === 'free') return false
  return next.format !== prev.format || (next.format === 'template' && !sameHeadings(prev.headings, next.headings))
}

const sameForm = (a: AiRule, b: AiRule) => a.format === b.format && (a.format !== 'template' || sameHeadings(a.headings, b.headings))

/**
 * What two limits allow together (SQL twin: inkling_access_meet, migration 0068). Two that do not contain one
 * another (append and suggest, two different forms) have only reading in common.
 */
export function aiRuleMeet(a: AiRule, b: AiRule): AiRule {
  if (a.level === 'none' || b.level === 'none') return { level: 'none', format: 'free', headings: null }
  if (a.level === 'edit') return { level: b.level, format: b.format, headings: b.headings }
  if (b.level === 'edit') return { level: a.level, format: a.format, headings: a.headings }
  if (a.level === 'suggest' && b.level === 'suggest') return { level: 'suggest', format: 'free', headings: null }
  if (a.level === 'append' && b.level === 'append') {
    if (a.format === 'free') return { level: 'append', format: b.format, headings: b.headings }
    if (b.format === 'free' || sameForm(a, b)) return { level: 'append', format: a.format, headings: a.headings }
  }
  return { level: 'read', format: 'free', headings: null }
}

export const sameAiRule = (a: AiRule, b: AiRule): boolean => !aiRuleWidens(a, b) && !aiRuleWidens(b, a)

/** PUT /pages/:id/ai-access. `level: null` = back to what the page inherits (or no level for the section). */
export const setAiAccessSchema = z
  .object({
    /** page = this page and everything under it; section = the pages under this page's divider */
    target: z.enum(['page', 'section']).default('page'),
    level: z.enum(AI_LEVELS).nullable(),
    format: z.enum(AI_FORMATS).default('free'),
    /** format 'template': the template whose headings every addition must have */
    templateId: z.string().max(100).optional(),
    /** refused with 409 AI_ACCESS_CHANGED when it would allow anything more than now: for a caller that believes it only takes away */
    narrowOnly: z.boolean().optional(),
    /** `stamp` of the preview the person saw: refused with 409 AI_ACCESS_CHANGED when it would open something else by now */
    seen: z.string().max(100).optional(),
  })
  .strict()
  .refine((v) => v.format === 'free' || v.level === 'append', { message: 'format is only for level "append"' })
  .refine((v) => (v.format === 'template') === (v.templateId !== undefined), { message: 'templateId goes with format "template"' })
export type SetAiAccessInput = z.infer<typeof setAiAccessSchema>

/**
 * What limits a page at its own place, as the page list carries it: its own limits and those of its section
 * together. `opens`: a person opened it further than the pages above it allow (docs/adr/2768-*).
 */
export type PageAiMark = Pick<AiRule, 'level' | 'format'> & { opens?: true }

/**
 * The marks to show in one sidebar list (in its order): a page that only has the level of the section it stands
 * in needs none, the divider's line says it.
 */
export function aiMarksShown(list: { id: string; dividerBefore?: boolean; ai?: PageAiMark; aiSection?: PageAiMark }[]): Map<string, PageAiMark> {
  const out = new Map<string, PageAiMark>()
  let section: PageAiMark | undefined
  for (const p of list) {
    if (p.dividerBefore) section = p.aiSection
    if (p.ai && !(section && section.level === p.ai.level && section.format === p.ai.format)) out.set(p.id, p.ai)
  }
  return out
}

/** The limits stored in one place, taken together (PageAiAccessDTO.own / .section, and each entry of the workspace's list). */
export interface AiAccessRowDTO extends AiRule {
  pageId: string
  target: 'page' | 'section'
  /** own = set here; section = only its section's; kept = only what it kept from a place it was moved from */
  origin: 'own' | 'section' | 'kept'
  /** A person opened it further than its place allows. */
  opens?: true
}

export interface AiCanDTO {
  /** The widest rule the caller can set here (a connection: its person). */
  max: AiRule
  /** Somebody else's limit is what holds it there. */
  byOthers: boolean
  /** Something set here is the caller's to lift. */
  lift: boolean
  /** The caller is an admin and the level here is only somebody else's, who can lift it: setting it makes it the admin's too. */
  take: boolean
}

/** GET /pages/:id/ai-access */
export interface PageAiAccessDTO {
  pageId: string
  /** What applies here now. */
  effective: AiRule
  /**
   * The page the limit that decided last is stored on; null = nothing limits it (the default). '' title: not shown to
   * this caller, and then there is no `id` either (docs/adr/3012-*). `section`: it is the section the page stands in, and the title is its
   * divider's label.
   */
  from: { id?: string; title: string; section?: true } | null
  own: AiAccessRowDTO | null
  /** The level of the section this page's divider starts; null without one. */
  section: AiAccessRowDTO | null
  /** What applies in that section with what the pages above allow; null when the page has no divider. */
  sectionEffective: AiRule | null
  /** What the caller may do: set a stricter level (`narrow`), and how far they may open each (docs/adr/2768-*). */
  can: { narrow: boolean; page: AiCanDTO; section: AiCanDTO | null }
}

/** PUT /pages/:id/ai-access → 200 applied, 202 waiting for a person. */
export type SetAiAccessResult =
  | { status: 'applied'; access: PageAiAccessDTO; changed: string[] }
  | { status: 'requested'; request: AiAccessRequestDTO }

export interface AiAccessRequestDTO extends Omit<AiRule, 'level'> {
  id: string
  pageId: string
  title: string
  target: 'page' | 'section'
  /** null = back to what the page inherits */
  level: AiLevel | null
  /** What applies on the page now. */
  now: AiRule
  requestedBy: { id: string; name: string } | null
  via: string | null
  createdAt: string
  canDecide: boolean
  /** Titles of the pages above it that the caller sees, outermost first: tells two pages of one name apart. */
  place: string[]
  /** What allowing it would open now; null when the caller cannot decide. `stamp` goes back with the answer. */
  would: AiSetPreviewDTO | null
}

/** POST /ai-access-requests/:id/decide (browser only). `seen` = would.stamp, needed to accept. */
export const decideAiAccessSchema = z
  .object({ accept: z.boolean(), seen: z.string().max(100).optional() })
  .strict()
  .refine((v) => !v.accept || v.seen !== undefined, { message: 'seen is needed to accept: the stamp of what the person was shown' })

/** GET /pages/:id/ai-access/preview?parentId=&beforeId=: what moving the page there would open to AI. */
export interface AiMovePreviewDTO {
  /** The page would be open to more than now if it took the level of its new place. */
  widens: boolean
  /** May the caller say so? */
  allowed: boolean
  now: AiRule
  there: AiRule
  /** Pages that AI does not see now and would see then (at most 20 titles, with the total). */
  opens: { total: number; titles: string[] }
}

/** GET /pages/:id/ai-access/preview?target=&level=: what setting the level would open to AI (docs/adr/2767-*). */
export interface AiSetPreviewDTO {
  /** Allows something it does not allow now, on a page or for the new pages of the section. */
  widens: boolean
  /** May the caller do it? */
  allowed: boolean
  /** Pages that AI does not see now and would see then (at most 20 titles, with the total; titles that repeat carry their place). */
  opens: { total: number; titles: string[] }
  /** Pages it sees already and could do more on (their titles as in `opens`). */
  more: number
  moreTitles: string[]
  /** The page (or section) would be open further than the pages above it allow: an exception made here. */
  exception: boolean
  /** Names exactly what is opened: sent back with the change (`seen`), so that nothing else is opened. */
  stamp: string
}

/** Error codes of the writes a level refuses. */
export const AI_ACCESS_LIMITED = 'AI_ACCESS_LIMITED'
export const AI_FORMAT = 'AI_FORMAT'
/** A change of the page tree that would carry pages this connection cannot see or change. */
export const AI_PARTIAL_TREE = 'AI_PARTIAL_TREE'
/** Vault sync from a client that would take hidden pages for deleted ones. */
export const SYNC_CLIENT_OUTDATED = 'SYNC_CLIENT_OUTDATED'
