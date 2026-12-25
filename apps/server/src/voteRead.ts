/**
 * Reading votes (docs/adr/2900-*, 2902-*): the one place where the counts, the reader's own vote and the names
 * of the voters get into the rows that are served. The votes are written in votes.ts.
 */
import { sql } from 'drizzle-orm'
import { votedPropKey, votersPropKey } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { currentConnectionKey } from './agentAccess'
import { db } from './db/index'

type Exec = Pick<typeof db, 'execute'>

export const uuids = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`
export const texts = (list: string[]) => sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))`

export const votesFields = (fields: CollectionField[]) => fields.filter((f) => f.type === 'votes')

/**
 * What an answer may say besides the count. Neither: counts only (guests, automations, and whatever is read by
 * others than the person it is made as: public pages, exports, what is sent to Notion; docs/adr/2902-*).
 */
export interface VotesFor {
  /** the database the rows are in: votes cast in another one do not count here */
  in: string
  /** `voted:<id>` where this person voted; only for an answer to that person */
  viewer?: string
  /** `voters:<id>`: the members of this workspace who voted, first vote first */
  membersOf?: string
}

/**
 * Votes of these rows into their props (in place), one statement for all of them, and none for a database
 * without a votes property. Names never leave a property that hides them, nor a vote that was cast hidden
 * (docs/adr/2902-*); a connection is not told its person's own hidden vote.
 */
export async function fillVotes(fields: CollectionField[], rows: { id: string; props: Record<string, unknown> }[], who: VotesFor, exec: Exec = db): Promise<void> {
  const list = votesFields(fields)
  if (!list.length || !rows.length) return
  const named = new Set(who.membersOf ? list.filter((f) => !f.votes?.anonymous).map((f) => f.id) : [])
  const hiding = new Set(list.filter((f) => f.votes?.anonymous).map((f) => f.id))
  const agent = currentConnectionKey() !== null
  const voted = who.viewer ? sql`coalesce(bool_or(v.user_id = ${who.viewer}::uuid), false)` : sql`false`
  const voters = named.size ? sql`coalesce(array_agg(v.user_id::text ORDER BY v.created_at, v.id) FILTER (WHERE m.user_id IS NOT NULL AND NOT v.hidden), '{}')` : sql`NULL::text[]`
  const members = named.size ? sql`LEFT JOIN workspace_members m ON m.workspace_id = ${who.membersOf!}::uuid AND m.user_id = v.user_id` : sql``
  const found = (await exec.execute(sql`
    SELECT v.page_id AS "pageId", v.field_id AS "fieldId", count(*)::int AS n, ${voted} AS voted, bool_or(v.hidden) AS hidden, ${voters} AS voters
      FROM row_votes v ${members}
     WHERE v.collection_id = ${who.in}::uuid AND v.page_id = ANY(${uuids(rows.map((r) => r.id))}) AND v.field_id = ANY(${texts(list.map((f) => f.id))})
     GROUP BY v.page_id, v.field_id
  `)) as unknown as { pageId: string; fieldId: string; n: number; voted: boolean; hidden: boolean; voters: string[] | null }[]
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const v of found) {
    const row = byId.get(v.pageId)
    if (!row) continue
    row.props[v.fieldId] = v.n
    if (v.voted && !(agent && (v.hidden || hiding.has(v.fieldId)))) row.props[votedPropKey(v.fieldId)] = true
    if (named.has(v.fieldId)) row.props[votersPropKey(v.fieldId)] = v.voters ?? []
  }
}
