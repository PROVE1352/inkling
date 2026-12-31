import { z } from 'zod'
import type { BasisSourceDTO } from '@inkling/shared'
import { basisOf, MAX_SOURCES } from '../basis'
import type { Basis, SourceRef } from '../basis'
import { runAsConnection } from './agentContext'
import { ToolError } from './core'
import type { ToolCtx } from './core'
import { resolvePageRef, shortId } from './shortIds'
import { attr, quoted } from './trust'

/**
 * `from` of the writing tools and what readers are told of it (docs/adr/3160-*, 3162-*). Titles are members' text: quoted, on one line, short.
 * Output of rows and pages without a source is what it was, to the byte.
 */

/** Page ids, each with a section or without: `1a2b3c4d`, `1a2b3c4d§prices`. */
export const fromArg = () => z.array(z.string()).optional()
export const FROM_ABOUT = 'Pages you read for this (id or id§section): readers see if they changed since'

/** `ids`: those looked up for other rows of the call. */
export async function parseFrom(ctx: ToolCtx, from: readonly unknown[] | undefined, ids = new Map<string, string>()): Promise<SourceRef[] | undefined> {
  if (from === undefined) return undefined
  if (from.length > MAX_SOURCES) throw new ToolError(`from: at most ${MAX_SOURCES} pages; name the ones it rests on. Nothing was written.`)
  const out: SourceRef[] = []
  for (const x of from) {
    if (typeof x !== 'string') throw new ToolError('from takes page ids, e.g. ["1a2b3c4d", "1a2b3c4d§prices"]. Nothing was written.')
    const at = x.indexOf('§')
    const section = at < 0 ? '' : x.slice(at + 1).trim()
    const ref = at < 0 ? x : x.slice(0, at)
    const id = ids.get(ref) ?? (await resolvePageRef(ctx, ref))
    ids.set(ref, id)
    out.push({ id, ...(section ? { section } : {}) })
  }
  return out
}

/** A title as it is quoted, without the control characters a terminal would act on. */
// eslint-disable-next-line no-control-regex
export const titled = (title: string) => quoted(title.replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' '))
export const minute = (iso: string) => `${iso.slice(0, 16)}Z`
export const sect = (a: string) => `§${[...attr(a)].slice(0, 80).join('')}`

/** `"Sales of January" (1a2b3c4d, unchanged)`, `"Prices" (5e6f7a8b§2026, changed 2026-12-27T05:44Z in §rent)` */
function sourceText(s: BasisSourceDTO): string {
  const when = s.changed ? `changed${s.changedAt ? ` ${minute(s.changedAt)}` : ''}${s.changedIn.length ? ` in ${s.changedIn.map(sect).join(', ')}` : ''}` : 'unchanged'
  return `${titled(s.title)} (${shortId(s.id)}${s.anchor ? sect(s.anchor) : ''}, ${when})`
}

const MAX_LINES = 12
const changedFirst = <T extends { changed: boolean }>(list: readonly T[]) => [...list.filter((x) => x.changed), ...list.filter((x) => !x.changed)]

function linesOf(all: readonly Basis[]): string[] {
  const by = new Map<string | null, Basis[]>()
  for (const b of all) by.set(b.section, [...(by.get(b.section) ?? []), b])
  const groups = changedFirst([...by].map(([section, list]) => ({ section, list, changed: list.some((b) => b.changed || b.edited) })))
  const lines = groups
    .slice(0, MAX_LINES)
    .map(({ section, list }) => `${section ? `${sect(section)}${list.some((b) => b.edited) ? ' (edited since)' : ''} ` : ''}based on: ${changedFirst(list).map(sourceText).join('; ')}`)
  return groups.length > MAX_LINES ? [...lines, `… ${groups.length - MAX_LINES} more sections with sources: read them by section`] : lines
}

/** Lines of a page read: what the row, and each section shown, was written from. `anchors`: only these sections. */
export async function basisLines(ctx: ToolCtx, pageId: string, anchors?: readonly string[]): Promise<string[]> {
  const all = await runAsConnection(ctx, () => basisOf(ctx.user, [pageId]))
  return linesOf(anchors ? all.filter((b) => b.section !== null && anchors.includes(b.section)) : all)
}

/** The same for several pages. */
export async function basisLinesOf(ctx: ToolCtx, pageIds: readonly string[]): Promise<Map<string, string[]>> {
  const all = await runAsConnection(ctx, () => basisOf(ctx.user, pageIds))
  return new Map([...new Set(all.map((b) => b.pageId))].map((id) => [id, linesOf(all.filter((b) => b.pageId === id))]))
}

const MAX_CHANGED_ROWS = 10
const MAX_SAME_ROWS = 25

/** Lines under a list of rows: the rows whose sources changed, by name, and in one line the rows whose sources did not. */
export async function rowBasisLines(ctx: ToolCtx, rowIds: readonly string[]): Promise<string[]> {
  const all = await runAsConnection(ctx, () => basisOf(ctx.user, rowIds, { rowsOnly: true }))
  if (!all.length) return []
  const by = new Map<string, Basis[]>()
  for (const b of all) by.set(b.pageId, [...(by.get(b.pageId) ?? []), b])
  const rows = rowIds.flatMap((id) => (by.has(id) ? [{ id, list: by.get(id)! }] : []))
  const changed = rows.filter((r) => r.list.some((b) => b.changed))
  const same = rows.filter((r) => !changed.includes(r))
  const out = changed.slice(0, MAX_CHANGED_ROWS).map((r) => `row ${shortId(r.id)} basis changed: ${r.list.filter((b) => b.changed).map(sourceText).join('; ')}`)
  if (changed.length > MAX_CHANGED_ROWS) out.push(`basis changed as well: ${changed.slice(MAX_CHANGED_ROWS).map((r) => shortId(r.id)).join(', ')}`)
  if (same.length) {
    const which = same.length === rowIds.length ? 'every row shown' : same.length <= MAX_SAME_ROWS ? `rows ${same.map((r) => shortId(r.id)).join(', ')}` : `${same.length} of the rows shown`
    out.push(`basis unchanged (the pages it was written from say the same as then): ${which}`)
  }
  return out
}

/** After a write: that its sources could not be kept, and those somebody changed between this connection's read and the write. */
export function staleLine(r: { basisChanged?: BasisSourceDTO[]; basisLost?: true }): string[] {
  const list = r.basisChanged ?? []
  const lost = r.basisLost ? ['The text is written, but its sources (from) could not be kept: name them again with your next edit of it.'] : []
  // a long page answers with its outline, and a section that is gone comes back with no other: only a read of all of it settles that
  const how = list.some((s) => !s.anchor) ? ' in full (a page: read_page full=true; a row: query_rows fields=["*"])' : ''
  return list.length ? [...lost, `Changed since you read it: ${list.map((s) => `${titled(s.title)} (${shortId(s.id)}${s.anchor ? sect(s.anchor) : ''})`).join(', ')}. Read it again${how} and check what you wrote.`] : lost
}

/** Suggestions wait for a person: what they were written from is not kept. */
export const notKept = (from: readonly unknown[] | undefined) => (from?.length ? '\nfrom was not kept: this is a suggestion.' : '')
