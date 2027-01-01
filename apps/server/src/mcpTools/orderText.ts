import { sql } from 'drizzle-orm'
import { BOARD_EVIDENCE_FIELD, stateOfRow, subItemsField, taskFlowOf } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { instructionRows } from '../agentInstructions'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { connectionKey } from '../leases'
import { visibleTo } from '../pageDto'
import { canStart, orderedName, resultsBefore } from '../taskOrder'
import { runAsConnection } from './agentContext'
import type { AfterWrite, ToolCtx } from './core'
import { shortId } from './shortIds'
import { cleanText, quoted, wrapUntrusted } from './trust'

// What an agent is told about the order of tasks when it starts one and when it finishes one (docs/adr/3173-*). In the answers only: the
// descriptions of the tools do not speak of it.

const EVIDENCE_MAX = 200
const cut = (s: string) => {
  const t = cleanText(s).trim()
  return [...t].length > EVIDENCE_MAX ? `${[...t].slice(0, EVIDENCE_MAX - 1).join('')}…` : t
}

/** An agent takes a task up: what the tasks before it came to, a line each. Titles and evidence are members' words, so they are marked as data. */
export async function resultsText(ctx: ToolCtx, done: AfterWrite, rowId: string): Promise<string[]> {
  const r = await done.read('what the tasks before it came to (query_rows)', () => runAsConnection(ctx, () => resultsBefore(db, ctx.user.id, rowId)), null)
  if (!r?.rows.length) return []
  const lines = r.rows.map((x) => `${orderedName(r.row.fields, x)} ${quoted(x.title || 'Untitled')}: ${cut(x.evidence) || 'nothing written down as evidence'}`)
  return [`Done before this${r.more ? ` (${r.more} more)` : ''}:`, wrapUntrusted(lines.join('\n'), { source: 'rows', id: r.row.collectionId.slice(0, 8) })]
}

/** An agent closed a task: what can start now because of it, and that nobody could check it when no evidence is there. */
export async function closedText(ctx: ToolCtx, done: AfterWrite, a: { collectionId: string; fields: CollectionField[]; rowId: string; props: Record<string, unknown> }): Promise<string[]> {
  const out: string[] = []
  const proof = a.fields.find((f) => f.id === BOARD_EVIDENCE_FIELD && f.type === 'text')
  if (proof && !String(a.props[proof.id] ?? '').trim()) out.push('The evidence of this row is empty: write there how one can check that this is done.')
  const learn = await done.read('where a correction can be proposed as a rule (get_instructions)', () => learnText(ctx, a), null)
  if (learn) out.push(learn)
  if (!taskFlowOf(a.fields, a.collectionId)) return out
  const next = await done.read('what can start now (query_rows)', () => runAsConnection(ctx, () => canStart(db, ctx.user, a, 5, a.rowId)), [])
  if (next.length) out.push(`Can start now: ${next.map((r) => orderedName(a.fields, r)).join(', ')}`)
  return out
}

/**
 * An agent closed a goal, its own or one it took over (docs/adr/3225-*): where to propose what a person corrected on the way. Said then and in no tool's description.
 * Null for a task under a goal, for a database without IDs, and where nobody designated a page of instructions.
 */
async function learnText(ctx: ToolCtx, a: { collectionId: string; fields: CollectionField[]; rowId: string; props: Record<string, unknown> }): Promise<string | null> {
  const parent = subItemsField(a.fields, a.collectionId)
  const above = parent ? a.props[parent.id] : null
  if (!a.fields.some((f) => f.type === 'uniqueId') || !connectionKey(ctx.user) || (Array.isArray(above) && above.length)) return null
  return runAsConnection(ctx, async () => {
    const [r] = (await db.execute(sql`
      SELECT ${pages.workspaceId} AS ws FROM pages WHERE ${pages.id} = ${a.rowId}::uuid AND ${pages.rowNumber} IS NOT NULL AND ${visibleTo(ctx.user.id)}`)) as unknown as { ws: string }[]
    if (!r) return null
    const [page] = await instructionRows([r.ws])
    if (!page) return null
    // by its row: an ID may stand for a goal on another board as well (agentRun.ts goalOfRule)
    return `If a person corrected you on this goal (an answer, a rejected or undone edit, a remark), propose it as a rule: update_page(pageId="${shortId(page.pageId)}", mode="append", as="${shortId(a.rowId)}", markdown="The rule in one sentence\\n> what the person said"), all of them in one call. A person approves or drops each. Nothing was corrected: propose nothing.`
  })
}

/** What a write of this status option means: work begins, or it is over. */
export function turnOf(fields: CollectionField[], written: Record<string, unknown>): 'starts' | 'ends' | null {
  for (const f of fields) {
    if (f.type !== 'select' || typeof written[f.id] !== 'string') continue
    const s = stateOfRow(written, f)
    if (f.options?.some((o) => stateOfRow({ [f.id]: o.id }, f) === 'done')) return s === 'doing' ? 'starts' : s === 'done' ? 'ends' : null
  }
  return null
}
