import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { CLAIM_TTL_MAX_S, RULES_SHOWN, SUGGESTION_STATUS_FILTERS, taskOutcomeSchema, workerTag } from '@inkling/shared'
import type { PageSuggestionsDTO, RowClaimDTO, SectionClaimDTO, SuggestionDTO } from '@inkling/shared'
import { claimLine } from '../leases'
import { rowClaimLine } from '../rowClaims'
import { ruleText } from '../autoAccept'
import { AfterWrite, call, text, ToolError, wrap, wrapWrite, idArg } from './core'
import type { ToolCtx } from './core'
import { resultsText } from './orderText'
import { endedBefore, putHereBy } from './overlap'
import { attr, cleanText, quoted, wrapUntrusted } from './trust'

/**
 * Working next to people (docs/adr/1530-* .. 1536-*): suggestions and section claims.
 *
 *   list_suggestions(pageId?)        a page's suggestions and claims, or this person's own suggestions
 *   withdraw_suggestion(id)          take back an open suggestion of yours
 *   claim_section(pageId, section?)  "working on this section (or row) until …" for this connection or worker
 *   release_section(pageId, section?)
 *
 * Accepting or rejecting is for people only (web app, personal API token); there is no tool for it.
 * Output is one fixed-format line per item with absolute minute timestamps (docs/adr/0937-*);
 * suggestion text and names are member/agent text and go through the untrusted wrapper (ADR 0976).
 */

const minute = (iso: string) => `${iso.slice(0, 16)}Z`
/** Characters of a suggestion's Markdown shown by list_suggestions(pageId). */
const SHOW_CHARS = 2_000

const where = (s: SuggestionDTO) => (s.anchor ? `§${attr(s.anchor)}` : 'whole page')

/** The answer of a write that was kept as a suggestion (patch_section, update_page). */
export function suggestionMadeText(s: SuggestionDTO): string {
  // auto-accepted at once (docs/adr/1545-*)
  if (s.status === 'accepted' && s.rule) {
    const now = s.applied ? `§${attr(s.applied.anchor)} is now v=${s.applied.version}.` : 'the section was removed.'
    return `Done (${s.mode}): auto-accepted under ${ruleText(s.rule)} (suggestion ${s.id}); ${now}`
  }
  if (s.status === 'open' && s.autoAt) {
    return [
      `Not written yet: suggestion ${s.id} for ${where(s)} will be auto-accepted at ${minute(s.autoAt)} unless a person rejects it ` +
        '(or the section changes first, then a person decides).',
      'The result arrives in inbox as approval_result; list_suggestions(pageId) shows it; withdraw_suggestion(id) takes it back.',
    ].join('\n')
  }
  const why =
    s.origin === 'taint' // docs/adr/2041-*
      ? 'this connection recently read content flagged as a possible prompt injection'
      : s.origin === 'asked'
      ? 'you asked for a suggestion (suggest=true)'
      : s.origin === 'policy'
        ? "the workspace's agent edit policy applies"
        : s.reviewReason
          ? "this page's lock accepts agent edits only by its auto-accept rules"
          : 'this page is locked to "agents: suggestions only"'
  return [
    `Not written: kept as suggestion ${s.id} for ${where(s)} of page ${s.pageId} (${s.mode}), because ${why}.`,
    ...(s.reviewReason ? [`needs review: ${s.reviewReason}`] : []),
    'A person with edit access accepts or rejects it in the web app; the result arrives in inbox as approval_result.',
    `list_suggestions(pageId) shows it; withdraw_suggestion(id) takes it back; ${s.rules === undefined ? 'a new suggestion from this connection for the same section replaces it.' : 'what you propose next waits beside it.'}`,
    ...(s.rules !== undefined && s.rules > RULES_SHOWN ? [`It has ${s.rules} sentences, and people are shown ${RULES_SHOWN} at a time. Propose at most ${RULES_SHOWN} in one call, and only what was corrected.`] : []),
  ].join('\n')
}

/** The answer of patch_sections when its edits were kept as suggestions. */
export function suggestionsMadeText(list: SuggestionDTO[]): string {
  if (list.length === 1) return suggestionMadeText(list[0])
  const s = list[0]
  const why =
    s.origin === 'taint' ? 'this connection recently read content flagged as a possible prompt injection'
    : s.origin === 'lock' ? 'this page is locked to "agents: suggestions only"' : s.origin === 'policy' ? "the workspace's agent edit policy applies" : 'you asked for suggestions (suggest=true)'
  const state = (x: SuggestionDTO) =>
    x.status === 'accepted' && x.rule
      ? `auto-accepted under ${ruleText(x.rule)}`
      : x.autoAt
        ? `auto-accepted at ${minute(x.autoAt)} unless rejected`
        : x.reviewReason
          ? `needs review: ${x.reviewReason}`
          : 'waits for a person'
  return [
    `Not written: kept as ${list.length} suggestions on page ${s.pageId}, because ${why}:`,
    ...list.map((x) => `- ${x.id} for ${where(x)} (${x.mode}): ${state(x)}`),
    'A person with edit access accepts or rejects each in the web app; results arrive in inbox as approval_result.',
    `list_suggestions(pageId) shows them; withdraw_suggestion(id) takes one back; ${list.some((x) => x.rules !== undefined) ? 'what you propose next waits beside them.' : 'a new suggestion from this connection for a section replaces its open one.'}`,
  ].join('\n')
}

function suggestionLine(s: SuggestionDTO): string {
  const by = `${quoted(s.author.name)}${s.via ? ` (via ${quoted(s.via)}${cleanText(workerTag(s.agent, s.run))})` : ''}`
  const decider =
    s.status === 'withdrawn'
      ? 'withdrawn'
      : s.status === 'superseded'
        ? `replaced by ${s.supersededBy ?? 'a newer suggestion'}`
        : s.rule
          ? `by rule (${attr(s.rule)})`
          : `by ${s.decidedBy?.name ? quoted(s.decidedBy.name) : 'someone'}`
  const pending = s.status === 'open' ? (s.autoAt ? ` | auto-accept at ${minute(s.autoAt)}` : s.reviewReason ? ` | needs review: ${attr(s.reviewReason)}` : '') : ''
  const decided = s.decidedAt ? ` | ${decider} ${minute(s.decidedAt)}` : pending
  // accepted_partial (docs/adr/1622-*): the agent learns that only some of its hunks went in.
  const status = s.partial ? `${s.status} (${s.partial.applied} of ${s.partial.total} changes applied)` : s.status
  return `${s.id} | ${status} | page ${s.pageId} ${where(s)} | ${s.mode} | ${by} | ${minute(s.createdAt)}${decided}`
}

export function renderPageSuggestions(pageId: string, r: PageSuggestionsDTO): string {
  const out: string[] = []
  const open = r.suggestions.filter((s) => s.status === 'open')
  const others = r.suggestions.length - open.length
  out.push(`${open.length} open suggestion(s) on page ${pageId}${others ? `, ${others} not open` : ''}`)
  for (const s of r.suggestions) {
    out.push(suggestionLine(s))
    if (s.status === 'open' && s.markdown) {
      const md = s.markdown.length > SHOW_CHARS ? `${s.markdown.slice(0, SHOW_CHARS)}\n[… ${s.markdown.length - SHOW_CHARS} more chars]` : s.markdown
      out.push(wrapUntrusted(md, { source: 'suggestion', id: s.id }))
    }
  }
  if (r.claims.length) {
    out.push('Claims:')
    for (const c of r.claims) out.push(`- §${attr(c.anchor)} ${claimText(c)}`)
  }
  return out.join('\n')
}

const claimText = (c: SectionClaimDTO) => cleanText(claimLine(c))

export function registerCollabTools(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'list_suggestions',
    {
      title: 'List suggestions',
      description:
        'Suggested edits waiting for a person, and their outcome. With pageId: that page\'s suggestions (open ones with their ' +
        'Markdown) and its section claims. Without: your own suggestions (open, and decided in the last 7 days).',
      inputSchema: {
        pageId: idArg('page').optional().describe('Page id (default: your own suggestions everywhere)'),
        status: z
          .enum(SUGGESTION_STATUS_FILTERS)
          .optional()
          .describe('open (default), decided (accepted, accepted_partial, rejected), all, or one status (withdrawn, superseded, …)'),
      },
    },
    wrap(async ({ pageId, status }) => {
      // One status filter for both paths (docs/adr/1626-*).
      const query = { status: status ?? 'open' }
      if (pageId) {
        const res = await call(ctx, 'GET', `/api/pages/${pageId}/suggestions`, { query })
        return text(renderPageSuggestions(pageId, res.json() as PageSuggestionsDTO))
      }
      const { suggestions } = (await call(ctx, 'GET', '/api/suggestions', { query })).json() as { suggestions: SuggestionDTO[] }
      if (!suggestions.length) {
        return text(`No suggestions of yours with status ${query.status}.${query.status === 'all' ? '' : ' status: "all" lists every state.'}`)
      }
      return text([`${suggestions.length} suggestion(s) of yours, status ${query.status} (newest first):`, ...suggestions.map(suggestionLine)].join('\n'))
    }),
  )

  server.registerTool(
    'withdraw_suggestion',
    {
      title: 'Withdraw suggestion',
      description: 'Take back one of your open suggestions (id from list_suggestions or patch_section). A suggestion that is no longer open (replaced, decided, withdrawn) is answered with its state.',
      inputSchema: { suggestionId: idArg('full').describe('Suggestion id') },
    },
    wrapWrite(ctx, async ({ suggestionId }) => {
      const { suggestion } = (await call(ctx, 'POST', `/api/suggestions/${suggestionId}/withdraw`)).json() as { suggestion: SuggestionDTO }
      return text(`Withdrawn: suggestion ${suggestion.id} for ${where(suggestion)} of page ${suggestion.pageId}.`)
    }),
  )

  server.registerTool(
    'claim_section',
    {
      title: 'Claim section',
      description:
        'Keep other agents from writing one section, or a database row (pageId = row id, no section), while you work on it. ' +
        'Ends by itself (5 min; row 10, and 10 more with each write to it) or with release_section. People are never blocked.',
      inputSchema: {
        pageId: idArg('page'),
        section: z.string().trim().min(1).max(500).optional().describe('Section anchor, heading text or heading block id'),
        minutes: z.number().int().min(1).max(CLAIM_TTL_MAX_S / 60).optional(),
      },
    },
    wrapWrite(ctx, async ({ pageId, section, minutes }) => {
      const res = await call(ctx, 'POST', `/api/pages/${pageId}/claims`, {
        json: { ...(section ? { section } : {}), ...(minutes ? { ttlSeconds: minutes * 60 } : {}) },
      })
      if (!section) {
        const { claim, was } = res.json() as { claim: RowClaimDTO; was: RowClaimDTO | null }
        const done = new AfterWrite()
        const from = await done.read('who put it here', () => putHereBy(ctx, pageId), null)
        const ended = await done.read('how it ended before', () => endedBefore(ctx, pageId), null)
        const results = await resultsText(ctx, done, pageId) // docs/adr/3173-*
        return text(
          [
            `Claimed row ${pageId} until ${minute(claim.expiresAt)}; each write to it keeps it 10 minutes more. release_section(pageId, outcome=done, failed or not_needed) when you are done: who put it there and who works before or after it is told.`,
            ...(from ? [from] : []),
            ...(ended ? [ended] : []),
            ...(was ? [`Taken over: ${rowClaimLine(was)}. See what is there already (query_rows, read_page) before you go on.`] : []),
            ...results,
          ].join('\n'),
        )
      }
      const { claim } = res.json() as { claim: SectionClaimDTO }
      return text(`Claimed §${attr(claim.anchor)} of page ${pageId} until ${minute(claim.expiresAt)}. release_section when you are done.`)
    }),
  )

  server.registerTool(
    'release_section',
    {
      title: 'Release section',
      description: 'End your claim on a section or row.',
      inputSchema: {
        pageId: idArg('page'),
        section: z.string().trim().min(1).max(500).optional(),
        outcome: taskOutcomeSchema.optional(),
      },
    },
    wrapWrite(ctx, async ({ pageId, section, outcome }) => {
      const res = await call(ctx, 'DELETE', `/api/pages/${pageId}/claims`, { query: { ...(section ? { section } : {}), ...(outcome ? { outcome } : {}) } })
      const { released } = res.json() as { released: boolean }
      if (!released) throw new ToolError(`This connection${section ? '' : ' (or worker)'} holds no claim on that ${section ? 'section' : 'row'} (it may have ended already)`)
      // not whom it reached: that would tell of rows this connection may not see (docs/adr/3220-*)
      const how = outcome ? ` as ${outcome.replace('_', ' ')}` : ''
      return text(section ? `Released §${attr(section)} of page ${pageId}${how}.` : `Released row ${pageId}${how}.`)
    }),
  )
}
