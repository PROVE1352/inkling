import { BOARD_EVIDENCE_FIELD, stateOfRow, taskFlowOf } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { db } from '../db/index'
import { canStart, orderedName, resultsBefore } from '../taskOrder'
import { runAsConnection } from './agentContext'
import type { AfterWrite, ToolCtx } from './core'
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
  if (!taskFlowOf(a.fields, a.collectionId)) return out
  const next = await done.read('what can start now (query_rows)', () => runAsConnection(ctx, () => canStart(db, ctx.user, a, 5, a.rowId)), [])
  if (next.length) out.push(`Can start now: ${next.map((r) => orderedName(a.fields, r)).join(', ')}`)
  return out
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
