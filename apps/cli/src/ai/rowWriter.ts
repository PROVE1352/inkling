import type { Mcp } from './mcp'
import { CliError, EXIT } from './errors'
import type { InputRow } from './rowInput'

/**
 * The one place that turns rows into tool calls (docs/adr/2623-*): `create_rows` takes a batch, writes
 * all of it or nothing, and with the same `key` and rows again adds nothing and names the first rows.
 */
export const BATCH = 200
/** JSON of one batch, well under what the server takes in a request; long cells make smaller batches. */
export const BATCH_CHARS = 1_000_000

/** `_meta["inkling/rows"]` of the answer: for programs, not shown to models. */
interface RowsMeta {
  status?: string
  rows?: { id: string }[]
  problems?: { row: number; message: string }[]
}
const metaOf = (m: Record<string, unknown> | undefined) => (m?.['inkling/rows'] ?? {}) as RowsMeta

/** The first rows of `rows` that go into one call. */
export function nextBatch(rows: InputRow[], from: number): InputRow[] {
  const out: InputRow[] = []
  let size = 0
  for (let i = from; i < rows.length && out.length < BATCH; i++) {
    size += JSON.stringify(rows[i].properties).length + rows[i].title.length
    if (out.length && size > BATCH_CHARS) break
    out.push(rows[i])
  }
  return out
}

/** One line per distinct problem, with the lines of the file that have it. */
export function problemLines(problems: { row: number; message: string }[], batch: InputRow[]): string {
  const by = new Map<string, number[]>()
  for (const p of problems) by.set(p.message, [...(by.get(p.message) ?? []), batch[p.row - 1]?.line ?? p.row])
  const all = [...by].map(([m, at]) => `line${at.length > 1 ? 's' : ''} ${at.slice(0, 10).join(', ')}${at.length > 10 ? ` and ${at.length - 10} more` : ''}: ${m}`)
  return [...all.slice(0, 20), ...(all.length > 20 ? [`… ${all.length - 20} more problems`] : [])].join('\n')
}

export async function writeRows(mcp: Mcp, collectionId: string, rows: InputRow[], template: string, key: string, from?: string[]): Promise<{ ids: string[]; notes: string[] }> {
  try {
    const { text, meta } = await mcp.call('create_rows', { collectionId, rows: rows.map((r) => ({ ...r.properties, Title: r.title })), template, key, ...(from ? { from } : {}) })
    const m = metaOf(meta)
    if (m.status !== 'added' && m.status !== 'repeated') throw new CliError(EXIT.FAILED, 'the server did not say whether the rows were added', undefined, true)
    // e.g. links the server ignored
    return { ids: (m.rows ?? []).map((r) => r.id), notes: text.split('\n').filter((l) => l.startsWith('Note: ') || l.startsWith('Changed since you read it: ')) }
  } catch (err) {
    if (!(err instanceof CliError)) throw err
    // The key was made for this batch alone, so whoever used it added these rows.
    if (err.code === 'ROWS_KEY_USED') return { ids: [], notes: [] }
    if (/Tool create_rows not found/.test(err.message)) throw new CliError(EXIT.FAILED, `${mcp.server} runs an Inkling older than 0.29, which cannot add many rows at once; nothing was added`)
    const { problems } = metaOf(err.meta)
    if (problems?.length) throw new CliError(err.exit, problemLines(problems, rows), err.code)
    throw err
  }
}
