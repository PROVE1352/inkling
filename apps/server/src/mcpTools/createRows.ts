import { z } from 'zod'
import type { BasisSourceDTO, CollectionField, CreateRowsResultDTO } from '@inkling/shared'
import { CREATE_ROWS_MAX, parseUniqueId } from '@inkling/shared'
import { formatCell, mapWrite, needsMembers, ValueError } from '../collectionQuery/values'
import type { MappedWrite } from '../collectionQuery/values'
import { connectionKey } from '../leases'
import type { QueryRowsDTO } from '../routes/collectionQuery'
import { contextAfterWrite, withApplies } from './agentContext'
import {
  assertSanitized,
  assignedStatusLine,
  filledCells,
  loadMembers,
  loadRowTemplates,
  pickRowTemplate,
  relationTitles,
  resolveRelationRefs,
  today,
} from './collectionTools'
import { AfterWrite, call, idArg, text, ToolError, wrapWrite } from './core'
import { fromArg, parseFrom, staleLine } from './basisText'
import type { SourceRef } from '../basis'
import type { CallToolResult, McpServer, ToolCtx } from './core'
import { printedIds } from './contextTools'
import { otherRunsText } from './overlap'
import { cleanText, wrapUntrusted } from './trust'

/**
 * create_rows (docs/adr/2643-*): many rows in one call and one transaction, through
 * POST /api/pages/:id/collection/rows/many. Names and values are mapped here with update_row's
 * strict rules, for every row before anything is sent, so one answer lists every problem.
 *
 * Programs (inklingctl add-rows) read the same answer from the result's `_meta[ROWS_META]`, which
 * clients do not hand to the model: the ids and versions, or the problems by row number.
 */
export const ROWS_META = 'inkling/rows'
export interface RowsMeta {
  /** added: written now; repeated: the key had added these before; refused: nothing was written. */
  status: 'added' | 'repeated' | 'refused'
  /** Full ids and versions, in the order sent (added, repeated). */
  rows?: { id: string; version: string }[]
  /** repeated: rows of the first call that are in the trash or moved since. */
  gone?: number
  /** refused: 1-based row numbers with what is wrong; absent rows are fine. */
  problems?: { row: number; message: string }[]
  /** refused: more rows than one call takes. */
  max?: number
}
const withMeta = (r: CallToolResult, meta: RowsMeta): CallToolResult => ({ ...r, _meta: { [ROWS_META]: meta } })
const refused = (message: string, meta: Omit<RowsMeta, 'status'>): CallToolResult =>
  withMeta({ isError: true, content: [{ type: 'text', text: `Error: ${message}` }] }, { status: 'refused', ...meta })


/** "row 3", "rows 1-4, 9" */
export function rowRanges(rows: number[]): string {
  const parts: string[] = []
  for (let i = 0; i < rows.length; ) {
    let j = i
    while (j + 1 < rows.length && rows[j + 1] === rows[j] + 1) j++
    parts.push(i === j ? `${rows[i]}` : `${rows[i]}-${rows[j]}`)
    i = j + 1
  }
  return `row${rows.length > 1 ? 's' : ''} ${parts.join(', ')}`
}

/** One line per distinct problem with the rows that have it; at most 20 lines. */
export function rowProblems(problems: { row: number; message: string }[]): string {
  const by = new Map<string, number[]>()
  for (const p of problems) by.set(p.message, [...(by.get(p.message) ?? []), p.row])
  const lines = [...by].map(([m, rows]) => `${rowRanges([...new Set(rows)])}: ${m}`)
  return [...lines.slice(0, 20), ...(lines.length > 20 ? [`… ${lines.length - 20} more problems`] : [])].join('\n')
}

/** `Name: value` parts every row shares are said once; the rest stay with their row. */
export function splitShared(rows: string[][]): { shared: string[]; own: string[][] } {
  if (rows.length < 2) return { shared: [], own: rows }
  const shared = rows[0].filter((x) => rows.every((r) => r.includes(x)))
  return { shared, own: rows.map((r) => r.filter((x) => !shared.includes(x))) }
}

export function registerCreateRows(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'create_rows',
    {
      title: 'Create collection rows',
      description:
        `Add 1 to ${CREATE_ROWS_MAX} rows to a collection, all or none (a wrong value names its row). rows: [{"Title": "…", "Status": "Done"}, …], property ` +
        'NAMES and values as in update_row; they win over the template\'s defaults. template: a row template name or id (query_rows ' +
        'describe=true lists them) for every row; omitted = the collection\'s default, "none" = empty rows. Returns id and version of each row, in order.',
      inputSchema: {
        collectionId: idArg('page'),
        // the maximum is checked below: the SDK's own message would not say what to do
        rows: z.array(z.record(z.string().max(100), z.unknown())).min(1).describe('{ "Title" or property name: value }'),
        template: z.string().max(100).optional(),
        inputs: z.record(z.string().max(200), z.string().max(2000)).optional().describe("Answers to the template's {{input:…}} prompts"),
        from: fromArg().describe('As in update_row, for every row; "$from" in a row: for that row'),
        key: z.string().trim().min(1).max(100).optional().describe('Retry-safe: the same key and rows again add nothing and return the first result, as long as those rows exist'),
      },
    },
    wrapWrite(ctx, async ({ collectionId, rows: given, template, inputs, key, from: fromAll }) => {
      let rows = given
      if (rows.length > CREATE_ROWS_MAX) {
        return refused(`at most ${CREATE_ROWS_MAX} rows per call; got ${rows.length}. Nothing was written: send them in several calls, each with its own key.`, { max: CREATE_ROWS_MAX })
      }
      const def = (await call(ctx, 'GET', `/api/pages/${collectionId}/collection/query`, { query: { describe: '1' } })).json() as QueryRowsDTO
      const fields: CollectionField[] = def.definitions ?? []
      // what single rows were written from (docs/adr/3160-*); a property of that name stays a property
      const own: (SourceRef[] | undefined)[] = []
      const known = new Map<string, string>()
      if (!fields.some((f) => f.name === '$from') && rows.some((r) => '$from' in r)) {
        for (const [i, r] of rows.entries()) {
          try {
            own.push(await parseFrom(ctx, r.$from === undefined ? undefined : Array.isArray(r.$from) ? r.$from : [r.$from], known))
          } catch (err) {
            throw err instanceof ToolError ? new ToolError(`row ${i + 1}: ${err.message}`) : err
          }
        }
        rows = rows.map(({ $from: _, ...r }) => r)
      }
      const from = await parseFrom(ctx, fromAll, known)
      const members = rows.some((r) => needsMembers(fields, r)) ? await loadMembers(ctx, def.workspaceId) : undefined
      const problems: { row: number; message: string }[] = []
      const mapped: MappedWrite[] = rows.map((r, i) => {
        try {
          const m = mapWrite(fields, r, { userId: ctx.user.id, today: today(), members, connection: connectionKey(ctx.user) || null, newRow: true })
          m.props = Object.fromEntries(Object.entries(m.props).filter(([, v]) => v !== null))
          assertSanitized(fields, m.props)
          return m
        } catch (err) {
          if (!(err instanceof ValueError || err instanceof ToolError)) throw err
          for (const line of err.message.split('\n')) problems.push({ row: i + 1, message: cleanText(line) })
          return { props: {}, relations: [] }
        }
      })
      // rows of this call that come before others of it, by title (docs/adr/3172-*); what reads like an ID is one
      const before = mapped.map((m, i) => afterHere(fields, mapped, m, i, problems))
      const titles = await relationTitles(ctx, mapped, fields)
      const links: Record<string, string[]>[] = []
      for (const [i, m] of mapped.entries()) {
        try {
          links.push(Object.fromEntries(Object.entries(await resolveRelationRefs(ctx, m, fields, titles)).filter(([, ids]) => ids.length)))
        } catch (err) {
          if (!(err instanceof ToolError)) throw err
          for (const line of err.message.split('\n')) problems.push({ row: i + 1, message: line })
          links.push({})
        }
      }
      const wrong = (list: typeof problems) => refused(`${rowProblems(list)}\nNothing was written: correct these and send all ${rows.length} rows again.`, { problems: list })
      if (problems.length) return wrong(problems)
      const templates = await loadRowTemplates(ctx, collectionId)
      const templateId = pickRowTemplate(templates, template)
      const res = await call(ctx, 'POST', `/api/pages/${collectionId}/collection/rows/many`, {
          json: {
            rows: mapped.map((m, i) => ({ ...(m.title ? { title: m.title } : {}), props: { ...m.props, ...links[i] }, ...(before[i].length ? { after: before[i] } : {}), ...(own[i]?.length ? { from: own[i] } : {}) })),
            ...(from?.length ? { from } : {}),
            ...(templateId !== undefined ? { template: templateId } : {}),
            ...(inputs ? { inputs } : {}),
            ...(key ? { key } : {}),
          },
          passStatuses: [400],
        })
      if (res.statusCode === 400) {
        // what only the write can see (a link to a row that is not there), by row as above
        const { error } = res.json() as { error: { code: string; message: string; rows?: { row: number; message: string }[] } }
        if (error.rows) return wrong(error.rows.map((x) => ({ row: x.row, message: cleanText(x.message) })))
        throw new ToolError(`${cleanText(error.message)} (${error.code}). Nothing was written.`)
      }
      const made = res.json() as CreateRowsResultDTO
      const metaRows = made.rows.map((r) => ({ id: r.id, version: r.version }))

      // The rows are there: from here on nothing may turn the answer into an error (docs/adr/2612-*).
      const done = new AfterWrite()
      const ids = printedIds(made.rows.map((r) => r.id))
      if (made.repeated) {
        const gone = made.repeated.gone
        return withMeta(text(
          [
            `Already added with this key at ${made.repeated.at.slice(0, 16)}Z: nothing was written now.` +
              (gone ? ` ${gone} of the ${gone + made.rows.length} rows are in the trash or moved.` : ' id and version of each row:'),
            ...made.rows.map((r) => `${ids.get(r.id)} v=${r.version}`),
          ].join('\n'),
        ), { status: 'repeated', rows: metaRows, gone })
      }
      const filled = await done.read('what the template filled in (query_rows)', () => filledIn(ctx, def.workspaceId, fields, made, mapped, links), [])
      const { shared, own: ownFilled } = splitShared(filled)
      const person = await done.read(
        'statuses of the people assigned',
        () => {
          const stored: Record<string, unknown>[] = made.rows.map((r) => r.props ?? {})
          return statusOfAll(def.workspaceId, fields, mapped, stored, ctx.user.id)
        },
        [],
      )
      const others = await otherRunsText(ctx, done, { workspaceId: def.workspaceId, collectionId, fields, rows: made.rows })
      const ac = await contextAfterWrite(ctx, [collectionId], done)
      const used = templates.templates.find((t) => t.id === made.templateId)
      const lines = made.rows.map((r, i) => `${rows.length > 1 ? `${i + 1} ` : ''}${ids.get(r.id)} v=${r.version}${ownFilled[i]?.length ? ` ${ownFilled[i].join('; ')}` : ''}`)
      const data = [...(shared.length ? [`filled in, every row: ${shared.join('; ')}`] : []), ...lines].join('\n')
      const missing = done.note()
      return withMeta(text(
        withApplies(
          ac,
          [
            `Added ${rows.length} row${rows.length > 1 ? 's' : ''} to "${cleanText(def.collection.title || 'Untitled')}"${used ? ` (template ${cleanText(used.name)})` : ''}:`,
            // template values and the ID prefix are member-written
            filled.some((f) => f.length) ? wrapUntrusted(data, { source: 'rows', id: collectionId.slice(0, 8) }) : data,
            ...person,
            ...staleLine(made as { basisChanged?: BasisSourceDTO[] }),
            ...others,
            ...(missing ? [missing] : []),
          ].join('\n'),
        ),
      ), { status: 'added', rows: metaRows })
    }),
  )
}

/** Takes the names of other rows of the call out of a row's "Comes after" and gives their numbers, from 1. */
function afterHere(fields: CollectionField[], rows: MappedWrite[], m: MappedWrite, i: number, problems: { row: number; message: string }[]): number[] {
  const rel = m.relations.find((r) => r.field.relation?.comesAfter)
  if (!rel) return []
  const uid = fields.find((f) => f.type === 'uniqueId')
  const out: number[] = []
  rel.refs = rel.refs.filter((ref) => {
    if (uid && parseUniqueId(uid, ref) !== null) return true
    const hits = rows.flatMap((r, k) => (k !== i && r.title && r.title.toLowerCase() === ref.toLowerCase() ? [k + 1] : []))
    if (!hits.length) return true
    if (hits.length > 1) problems.push({ row: i + 1, message: `"${cleanText(ref)}" is the title of ${rowRanges(hits)}; give them different titles` })
    else out.push(hits[0])
    return false
  })
  return [...new Set(out)]
}

/** For each new row the cells the server filled: a template's title and defaults, the ID. */
async function filledIn(ctx: ToolCtx, workspaceId: string, fields: CollectionField[], made: CreateRowsResultDTO, mapped: MappedWrite[], links: Record<string, string[]>[]): Promise<string[][]> {
  const personNames = new Map<string, string>()
  const unsent = (i: number, f: CollectionField) => !(f.id in mapped[i].props) && !(f.id in links[i])
  if (made.rows.some((r, i) => fields.some((f) => f.type === 'person' && unsent(i, f) && r.props?.[f.id]))) {
    for (const m of await loadMembers(ctx, workspaceId)) personNames.set(m.id, m.name)
  }
  const show = { refTitles: new Map<string, string>(), personNames }
  const columns = ['Title', ...fields.map((f) => cleanText(f.name))]
  return made.rows.map((r, i) => {
    const props = (r.props ?? {}) as Record<string, unknown>
    const cells = [formatCell({ kind: 'title', name: 'Title' }, r.title ?? '', props, show), ...fields.map((f) => (unsent(i, f) ? formatCell({ kind: 'field', name: f.name, field: f }, '', props, show) : ''))]
    return filledCells(fields, columns, cells, new Set([...Object.keys(mapped[i].props), ...Object.keys(links[i])]), !!mapped[i].title)
  })
}

/** The status line of everyone the rows assigned, once. */
async function statusOfAll(workspaceId: string, fields: CollectionField[], mapped: MappedWrite[], stored: Record<string, unknown>[], self: string): Promise<string[]> {
  const lines = new Set<string>()
  const seen = new Set<string>()
  for (const [i, m] of mapped.entries()) {
    const key = JSON.stringify(fields.filter((f) => f.type === 'person').map((f) => stored[i]?.[f.id] ?? null))
    if (seen.has(key)) continue
    seen.add(key)
    const line = await assignedStatusLine(workspaceId, fields, m.props, stored[i] ?? {}, self)
    if (line) lines.add(line)
  }
  return [...lines]
}
