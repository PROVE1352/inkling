import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { ClaimEnd } from '@inkling/shared'
import type { db } from './db/index'
import { currentRowCall } from './rowHistory/call'
import { notPrivateSql } from './sight'

/**
 * When an agent took a row and how it let go, as lines of `row_changes` (docs/adr/3222-*). They change nothing in the row: its history, undo, change
 * notices and version pass them over, as they do the word on how a task ended (`isChangeSql`). A claim that is only made to last longer leaves no line,
 * so there are two for each claim at most.
 *
 * Written in the transaction that makes or ends the claim: there is no claim without its line, and no line of one that was not made.
 */

type Exec = Pick<typeof db, 'execute'>

const TAKEN = 'claim_taken'
const END_KINDS: Record<ClaimEnd, string> = { released: 'claim_released', revoked: 'claim_revoked', lapsed: 'claim_lapsed', gone: 'claim_gone', demoted: 'claim_demoted' }
export const isTaken = (kind: string) => kind === TAKEN
export const claimEndOfKind = (kind: string): ClaimEnd | null => (Object.keys(END_KINDS) as ClaimEnd[]).find((e) => END_KINDS[e] === kind) ?? null

/** Whose claim it is. The line names the holder, also when somebody else ended the claim. */
export interface Held {
  pageId: string
  userId: string
  connection: string
  via: string | null
  agent: string | null
  runId: string | null
  expiresAt: Date | string
}
/** The columns of `Held`, of a claim under this alias. */
export const heldColumns = (l: SQL): SQL =>
  sql`${l}.page_id AS "pageId", ${l}.user_id AS "userId", ${l}.connection, ${l}.via, ${l}.agent, ${l}.run_id AS "runId", ${l}.expires_at AS "expiresAt"`

export async function noteClaims(exec: Exec, lines: readonly { how: 'taken' | ClaimEnd; held: Held }[]): Promise<void> {
  if (!lines.length) return
  // never the id of the call: undoing what a call wrote is not about its claims
  const rows = lines.map(({ how, held }, ord) => ({
    ord, p: held.pageId, call: randomUUID(), k: how === 'taken' ? TAKEN : END_KINDS[how], u: held.userId, via: held.via, conn: held.connection, agent: held.agent, run: held.runId,
    // it ended when its time was up, not when somebody noticed
    at: how === 'lapsed' ? new Date(held.expiresAt).toISOString() : null,
  }))
  await exec.execute(sql`
    INSERT INTO row_changes (page_id, collection_id, call_id, kind, cells, actor_id, via, conn, agent, run_id, source, owner_id, at)
    SELECT p.id, p.parent_id, r.call, r.k, NULL, r.u, r.via, r.conn, r.agent, r.run, ${currentRowCall()?.source ?? 'api'}::text, CASE WHEN ${notPrivateSql(sql`p`)} THEN NULL ELSE p.created_by END, coalesce(r.at, now())
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(ord int, p uuid, call uuid, k text, u uuid, via text, conn text, agent text, run uuid, at timestamptz)
      JOIN pages p ON p.id = r.p JOIN collections c ON c.page_id = p.parent_id
     ORDER BY r.ord`)
}
