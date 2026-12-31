import { sql } from 'drizzle-orm'
import { setSectionEventHook } from './context/changeLog'
import type { SectionEvent, SectionEventHook } from './context/changeLog'
import type { Exec } from './outbox'
import { inSection, mergeBundle } from './webhookBundle'
import type { BundleEditor, BundleInput, UpdateBundle } from './webhookBundle'
import { enabledHooks, targetCoverage } from './webhookTargets'
import type { CachedHook } from './webhookTargets'
import type { WebhookEventInput } from './webhooks'
import { errorText } from './errors'

/**
 * page_updated: body changes of a hook's target, collected into batches (docs/adr/2601-*).
 *
 * The change log's consumer calls `collectUpdates` with every logged body change, in the transaction
 * that writes page_changes. A page in a target gets ONE pending outbox row per hook, the open batch:
 * its dedupe key names hook and page, later changes are merged into its payload, and each one moves
 * `available_at` to the end of a quiet minute, at most five minutes after the first change
 * (`created_at`). The delivery pass closes a batch by clearing the key in the statement that leases
 * the row (webhooks.ts), so a change logged after that starts a new row and finished rows, which are
 * kept for days, never stand in the way.
 *
 * Loaded by the change log on the first body change (it imports nothing from here), so it must not
 * import webhooks.ts at run time.
 */

/** When a batch is sent: after `quietMs` without a change, or `maxMs` after its first one. Tests shorten both. */
export const updateWindow = { quietMs: 60_000, maxMs: 5 * 60_000 }

/** Open batches per workspace: half of the workspace's webhook queue stays free for other events. */
export const MAX_OPEN_BATCHES = 100

const batchKey = (hookId: string, pageId: string) => `whu:${hookId}:${pageId}`

/**
 * A new page's first body is part of its creation (event page_created), so it is no update. It is one
 * when the page itself is the target, which nobody can choose before the page exists, or when an empty
 * page is filled later than a batch could wait.
 */
async function countsAsUpdate(exec: Exec, ev: SectionEvent): Promise<(h: CachedHook) => boolean> {
  if (!ev.first) return () => true
  const [p] = (await exec.execute(sql`
    SELECT created_at < now() - make_interval(secs => ${updateWindow.maxMs / 1000}) AS old FROM pages WHERE id = ${ev.pageId}::uuid
  `)) as unknown as { old: boolean }[]
  return (h) => !!p && (p.old || h.target?.pageId === ev.pageId)
}

/** Who made the change; several people typing at once are all named, though none is the author of the row. */
function editorsOf(ev: SectionEvent): BundleEditor[] {
  if (ev.actor) return [{ id: ev.actor.userId, via: ev.actor.via }]
  if (ev.typedBy) return [{ id: ev.typedBy, via: null }]
  return ev.typing.map((id) => ({ id, via: null }))
}

async function collect(exec: Exec, ev: SectionEvent, hooks: CachedHook[], origin: string | null): Promise<boolean> {
  const changes: BundleInput[] = ev.changes.flatMap((c) => (c.where ? [{ anchor: c.anchor, where: c.where }] : []))
  if (changes.length === 0) return false
  const { covers } = await targetCoverage(exec, ev.workspaceId, hooks.map((h) => h.target!), [ev.pageId])
  const counts = await countsAsUpdate(exec, ev)
  const editors = editorsOf(ev)
  const last = ev.actor || ev.typedBy ? editors[0] : null
  let queued = false
  for (const h of hooks) {
    const target = h.target!
    if (!covers(target, ev.pageId) || !counts(h)) continue
    const mine = target.blockId ? changes.filter((c) => inSection(c.where, target.blockId!)) : changes
    if (mine.length === 0) continue
    const own = target.blockId ? mine.find((c) => c.where.b === target.blockId && c.where.h1 !== null) : undefined
    if (own) {
      // the last known heading: named in the message, and in the settings once the section is gone
      await exec.execute(sql`
        UPDATE workspace_webhooks SET target_heading = ${own.where.t}
         WHERE id = ${h.id}::uuid AND target_block_id = ${target.blockId} AND target_heading IS DISTINCT FROM ${own.where.t}`)
    }
    const key = batchKey(h.id, ev.pageId)
    // The lock keeps the delivery pass off the row until this transaction ends. A pass that took the
    // row first has cleared the key: then there is no row to extend and a new one starts.
    const [open] = (await exec.execute(sql`
      SELECT id::text AS id, payload FROM outbox WHERE dedupe_key = ${key} FOR UPDATE
    `)) as unknown as { id: string; payload: { event: WebhookEventInput } }[]
    const prev = open?.payload.event
    // a batch of the section the hook followed before its target was changed is started over
    const same: UpdateBundle | null = prev?.update && prev.update.block === target.blockId ? prev.update : null
    const by = last ?? (same && prev?.actorId ? { id: prev.actorId, via: prev.via ?? null } : null)
    const event: WebhookEventInput = {
      type: 'page_updated',
      workspaceId: ev.workspaceId,
      pageId: ev.pageId,
      actorId: by?.id ?? null,
      via: by?.via ?? null,
      update: mergeBundle(same, target.blockId, mine, editors),
    }
    const payload = JSON.stringify({ hookId: h.id, event })
    if (open) {
      await exec.execute(sql`
        UPDATE outbox SET payload = ${payload}::jsonb, origin = ${origin}, created_at = ${same ? sql`created_at` : sql`now()`},
               available_at = least(now() + make_interval(secs => ${updateWindow.quietMs / 1000}),
                                    ${same ? sql`created_at` : sql`now()`} + make_interval(secs => ${updateWindow.maxMs / 1000}))
         WHERE id = ${open.id}::bigint
      `)
      queued = true
      continue
    }
    const added = (await exec.execute(sql`
      INSERT INTO outbox (topic, origin, dedupe_key, workspace_id, payload, available_at)
      SELECT 'webhook', ${origin}, ${key}, ${ev.workspaceId}::uuid, ${payload}::jsonb,
             now() + make_interval(secs => ${Math.min(updateWindow.quietMs, updateWindow.maxMs) / 1000})
       WHERE (SELECT count(*) FROM outbox o
               WHERE o.topic = 'webhook' AND o.state = 'pending' AND o.workspace_id = ${ev.workspaceId}::uuid
                 AND o.payload->'event'->>'type' = 'page_updated') < ${MAX_OPEN_BATCHES}
      ON CONFLICT (dedupe_key) DO NOTHING
      RETURNING id
    `)) as unknown as unknown[]
    if (added.length > 0) queued = true
    else console.error(`[webhooks] page_updated of ${ev.pageId} not queued: ${MAX_OPEN_BATCHES} batches are waiting in workspace ${ev.workspaceId}`)
  }
  return queued
}

export const collectUpdates: SectionEventHook = async (tx, ev, origin) => {
  // The whole cost for a workspace without such a hook: this cached list.
  const hooks = (await enabledHooks(ev.workspaceId, tx)).filter((h) => h.target && h.events.includes('page_updated'))
  if (hooks.length === 0) return false
  try {
    // Its own savepoint: a notification that cannot be queued must not hold up the change log.
    return await tx.transaction((sp) => collect(sp, ev, hooks, origin))
  } catch (err) {
    console.error(`[webhooks] collecting an update of ${ev.pageId} failed: ${errorText(err)}`)
    return false
  }
}

setSectionEventHook(collectUpdates)
