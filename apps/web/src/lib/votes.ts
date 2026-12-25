// Votes on the screen (docs/adr/2900-*): what a cell and the line above the table say, the person's own press
// before the server has answered, and the words the view filter uses. No DOM.
import type { CollectionField, FilterCondition } from '@inkling/shared'
import { VOTED_BY_ME, votedPropKey, votersPropKey, votesAllowed } from '@inkling/shared'

type Row = { id: string; props: Record<string, unknown> }

export interface Votes {
  count: number
  mine: boolean
  /** member ids, first vote first; null when names are hidden */
  voters: string[] | null
}

export function votesOf(props: Record<string, unknown> | undefined, field: Pick<CollectionField, 'id' | 'votes'>): Votes {
  const n = props?.[field.id]
  const list = props?.[votersPropKey(field.id)]
  return {
    count: typeof n === 'number' ? n : 0,
    mine: props?.[votedPropKey(field.id)] === true,
    voters: field.votes?.anonymous ? null : Array.isArray(list) ? (list as string[]) : [],
  }
}

export interface VoteTally {
  /** votes I have used */
  mine: number
  total: number
  /** votes used per member; empty when names are hidden */
  people: Map<string, number>
}

export function tallyVotes(rows: Row[], field: Pick<CollectionField, 'id' | 'votes'>): VoteTally {
  const out: VoteTally = { mine: 0, total: 0, people: new Map() }
  for (const r of rows) {
    const v = votesOf(r.props, field)
    out.total += v.count
    if (v.mine) out.mine++
    for (const id of v.voters ?? []) out.people.set(id, (out.people.get(id) ?? 0) + 1)
  }
  return out
}

/** No vote left for another row (`single` never runs out: the vote moves). */
export function outOfVotes(field: Pick<CollectionField, 'votes'>, used: number): boolean {
  const max = votesAllowed(field)
  return !field.votes?.single && max !== null && used >= max
}

/** One row's keys with my vote put in or taken out; null when it is that way already. */
export function withMyVote(props: Record<string, unknown>, field: Pick<CollectionField, 'id' | 'votes'>, voted: boolean, me: string): Record<string, unknown> | null {
  const v = votesOf(props, field)
  if (v.mine === voted) return null
  return {
    [field.id]: Math.max(0, v.count + (voted ? 1 : -1)),
    [votedPropKey(field.id)]: voted ? true : null,
    ...(v.voters ? { [votersPropKey(field.id)]: voted ? [...v.voters.filter((x) => x !== me), me] : v.voters.filter((x) => x !== me) } : {}),
  }
}

/** What my press changes in the rows at hand: this row, and with one vote each the row it leaves. */
export function votePatches(rows: Row[], field: Pick<CollectionField, 'id' | 'votes'>, rowId: string, voted: boolean, me: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>()
  for (const r of rows) {
    const p = r.id === rowId ? withMyVote(r.props, field, voted, me) : voted && field.votes?.single ? withMyVote(r.props, field, false, me) : null
    if (p) out.set(r.id, p)
  }
  return out
}

// ---------------------------------------------------------------------------
// the view filter: "2 votes or more", "no votes", "not my choice yet"
// ---------------------------------------------------------------------------

export const VOTE_FILTERS = ['atLeast', 'atMost', 'none', 'mine', 'notMine'] as const
export type VoteFilter = (typeof VOTE_FILTERS)[number]

/** Stored with the conditions there are (gt, lt, empty, contains "me"), so every reader of a filter knows them. */
export function voteCondition(fieldId: string, kind: VoteFilter, n: number): FilterCondition {
  switch (kind) {
    case 'atLeast':
      return { fieldId, op: 'gt', value: n - 1 }
    case 'atMost':
      return { fieldId, op: 'lt', value: n + 1 }
    case 'none':
      return { fieldId, op: 'empty' }
    case 'mine':
      return { fieldId, op: 'contains', value: VOTED_BY_ME }
    case 'notMine':
      return { fieldId, op: 'contains', value: VOTED_BY_ME, not: true }
  }
}

/** The words for a stored condition; null for one made elsewhere (an agent's `= 3`), shown as any number's. */
export function voteFilterOf(c: FilterCondition): { kind: VoteFilter; n: number } | null {
  if (c.op === 'contains') return { kind: c.not ? 'notMine' : 'mine', n: 1 }
  if (c.not) return null
  if (c.op === 'empty') return { kind: 'none', n: 1 }
  const v = Number(c.value)
  if (c.value === undefined || c.value === '' || !Number.isInteger(v)) return null
  if (c.op === 'gt') return { kind: 'atLeast', n: v + 1 }
  if (c.op === 'lt') return { kind: 'atMost', n: v - 1 }
  return null
}
