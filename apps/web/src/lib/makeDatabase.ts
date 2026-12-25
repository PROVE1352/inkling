// Creates a database from the start screen's plan (docs/adr/2672-*): the page with its properties and views in one
// request, then the pasted rows through rows/many. That route refuses a value it cannot store (rows/batch drops
// it without a word), and its key makes a request that lost its answer safe to send again. When the rows cannot
// be added, the page goes too: a failed creation leaves nothing behind.
import type { CreatePageInput, PageMetaDTO } from '@inkling/shared'
import { CREATE_ROWS_MAX } from '@inkling/shared'
import type { StartPlan } from './startTable'

export interface MakeIo {
  createPage: (input: CreatePageInput) => Promise<PageMetaDTO>
  addRows: (pageId: string, rows: StartPlan['rows'], key: string) => Promise<unknown>
  /** To the trash and out of it. */
  removePage: (pageId: string) => Promise<unknown>
  wait?: (ms: number) => Promise<void>
}

/** The rows did not go in. `left`: the page could not be removed either (no connection). */
export class RowsNotAdded extends Error {
  left: PageMetaDTO | null
  constructor(cause: unknown, left: PageMetaDTO | null) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'RowsNotAdded'
    this.left = left
  }
}

const REQUEST_BYTES = 4 * 1024 * 1024 // the route takes 8 MiB
const TRIES = 3

/** Rows per request: at most CREATE_ROWS_MAX, and at most `maxBytes` of JSON (one row alone may be larger). */
export function rowChunks(rows: StartPlan['rows'], maxBytes = REQUEST_BYTES): StartPlan['rows'][] {
  const out: StartPlan['rows'][] = []
  let bytes = 0
  for (const row of rows) {
    const size = new TextEncoder().encode(JSON.stringify(row)).length
    const last = out[out.length - 1]
    if (last && last.length < CREATE_ROWS_MAX && bytes + size <= maxBytes) {
      last.push(row)
      bytes += size
    } else {
      out.push([row])
      bytes = size
    }
  }
  return out
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/** No answer, a busy server or "too many requests" is tried again; a refusal is not. */
async function again<T>(run: () => Promise<T>, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await run()
    } catch (err) {
      const { status, retryAfterMs } = err as { status?: number; retryAfterMs?: number | null }
      if (n >= TRIES || (status !== undefined && status !== 429 && status < 500)) throw err
      await wait(Math.min(retryAfterMs ?? n * 1000, 60_000))
    }
  }
}

export async function makeDatabase(
  input: Omit<CreatePageInput, 'kind'>,
  rows: StartPlan['rows'],
  io: MakeIo,
  onProgress?: (done: number, total: number) => void,
): Promise<PageMetaDTO> {
  const wait = io.wait ?? sleep
  // not sent again: without an answer it may have been made (the page has no key), and the person can look
  const page = await io.createPage({ ...input, kind: 'collection' })
  if (!rows.length) return page
  onProgress?.(0, rows.length)
  try {
    let done = 0
    for (const [n, part] of rowChunks(rows).entries()) {
      await again(() => io.addRows(page.id, part, `start:${n}`), wait)
      done += part.length
      onProgress?.(done, rows.length)
    }
  } catch (err) {
    const gone = await again(() => io.removePage(page.id), wait).then(() => true, () => false)
    throw new RowsNotAdded(err, gone ? null : page)
  }
  return page
}
