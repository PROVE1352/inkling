import { OLD_SUGGESTION_DAYS } from '@inkling/shared'
import type { SuggestOnlyDTO, TeamAgentActivityDTO, TeamAgentsDTO, TeamClaimDTO, TeamPersonDTO, TeamSuggestionDTO } from '@inkling/shared'

/** One AI of a person with everything the board says about it. `activity`: absent when only its claims or suggestions are left. */
export interface AgentAtWork {
  client: string
  activity?: TeamAgentActivityDTO
  claims: TeamClaimDTO[]
  suggestions: TeamSuggestionDTO[]
}

/**
 * The people of the board without the suggestions that are shown apart because they have waited too long
 * (docs/adr/3140-*); who has nothing else is left out. As it came while the server does not count those yet.
 */
export function withoutOld(d: TeamAgentsDTO): TeamPersonDTO[] {
  if (!d.totals.oldSuggestions) return d.people
  const before = Date.parse(d.now) - OLD_SUGGESTION_DAYS * 86_400_000
  return d.people.flatMap((p) => {
    // one on a page the reader cannot open is not in the list apart: it stays where it was
    const suggestions = p.suggestions.filter((s) => s.hidden || Date.parse(s.createdAt) >= before)
    if (suggestions.length === p.suggestions.length) return [p]
    return suggestions.length || p.claims.length || p.agents.length ? [{ ...p, suggestions }] : []
  })
}

/** By the name of the worker ("2" before "10"), those without one after them; of one worker, what ends first. What has stopped comes last. */
const byWorker = (a: TeamClaimDTO, b: TeamClaimDTO) =>
  Number(!!a.ended) - Number(!!b.ended) || Number(!a.agent) - Number(!b.agent) || (a.agent ?? '').localeCompare(b.agent ?? '', undefined, { numeric: true }) || a.expiresAt.localeCompare(b.expiresAt) || a.pageId.localeCompare(b.pageId)

/**
 * The AIs of a person, each with its own work (docs/adr/3101-*): those that have something in hand first, then those that
 * did something today. `resting`: the names of the ones with nothing to say but that they are connected.
 */
export function agentsOfPerson(p: TeamPersonDTO, states?: Record<string, SuggestOnlyDTO>): { busy: AgentAtWork[]; resting: string[] } {
  const all = new Map<string, AgentAtWork>()
  const of = (client: string) => {
    let a = all.get(client)
    if (!a) all.set(client, (a = { client, claims: [], suggestions: [] }))
    return a
  }
  for (const a of p.agents) of(a.client).activity = a
  for (const c of p.claims) of(c.client).claims.push(c)
  for (const s of p.suggestions) of(s.client).suggestions.push(s)
  const busy: AgentAtWork[] = []
  const resting: string[] = []
  for (const a of all.values()) {
    const d = a.activity
    const quiet = !a.claims.length && !a.suggestions.length && d && !d.edits && !d.created && !d.suggestions && !d.reverted && !d.connections.some((k) => states?.[k])
    if (quiet) resting.push(a.client)
    else busy.push({ ...a, claims: a.claims.sort(byWorker) })
  }
  const rank = (a: AgentAtWork) => (a.claims.length ? 0 : a.suggestions.length ? 1 : 2)
  return { busy: busy.sort((a, b) => rank(a) - rank(b)), resting }
}
