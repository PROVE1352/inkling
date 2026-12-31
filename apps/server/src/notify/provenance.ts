import { sql } from 'drizzle-orm'
import type { AuthUser } from '../auth'
import { recordCreatedVia } from '../context/changeLog'
import { writeTx } from '../db/index'
import { outboxCommitted } from '../outbox'
import { currentWorker } from '../rowHistory/call'

/**
 * Agent provenance of created pages (docs/adr/1005-*, resolves KNOWN-ISSUES AGENT-E5).
 *
 * Bulk creators (Markdown import, import-folder, templates) insert pages deep inside shared code. The
 * pages carry their client from the insert on; for an agent request the route then names it on the
 * `page_added` change-log rows that the same request wrote without one. Browser requests
 * (no `via`) do nothing. It never throws: the pages are committed by now, and an answer that says
 * "nothing was changed" (a deadlock, a lock timeout) would have them made a second time. Rows still in the change-log outbox are relabelled by a queued 'relabel'
 * entry that the consumer applies after them (docs/adr/1080-*).
 */
export async function markCreatedVia(pageIds: string[], user: Pick<AuthUser, 'id' | 'via'>): Promise<void> {
  const via = user.via?.slice(0, 100)
  if (!via || pageIds.length === 0) return
  const { agent = null, run } = currentWorker()
  const ids = sql`${`{${pageIds.join(',')}}`}::uuid[]`
  // The label, the rows already in the log and the relabel entry for rows still in the outbox
  // commit together (docs/adr/1150-*).
  const done = await writeTx(async (tx) => {
    await tx.execute(sql`UPDATE pages SET created_via = ${via} WHERE id = ANY(${ids}) AND created_via IS NULL`)
    await tx.execute(sql`
      UPDATE page_changes SET via_client = ${via}, actor_id = coalesce(actor_id, ${user.id}::uuid), agent = ${agent}, run_id = CASE WHEN workspace_id::text = ${run?.split('/')[0] ?? ''}::text THEN ${run?.split('/')[1] ?? null}::uuid END
       WHERE page_id = ANY(${ids}) AND kind = 'page_added' AND via_client IS NULL
    `)
    await recordCreatedVia(pageIds, via, user.id, tx)
    return true
  }).catch((err: unknown) => {
    console.error(`[inkling] provenance of ${pageIds.length} created page(s) not recorded`, err)
    return false
  })
  if (done) outboxCommitted(['change'])
}
