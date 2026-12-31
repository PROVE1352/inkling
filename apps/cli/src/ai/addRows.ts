import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { CliError, EXIT, usage } from './errors'
import { homeFile, lock, LockBusy, sleep } from './files'
import type { Mcp } from './mcp'
import type { InputRow } from './rowInput'
import { BATCH, nextBatch, writeRows } from './rowWriter'

/**
 * Adding many rows so that a run that stops half way can simply be run again (docs/adr/2623-*).
 *
 * The journal has one line per event: `{b, k}` before a batch is sent (row hashes, the batch's key),
 * `{d}` when the server confirmed it, `{x}` when it certainly did not happen. A batch that was begun
 * and never settled is sent again with its key before anything else: the server adds it once.
 */
interface Event {
  /** begun: hashes of the batch, in the order sent */
  b?: string[]
  /** … and its key */
  k?: string
  /** done: hashes */
  d?: string[]
  /** did not happen */
  x?: string[]
}

export interface JournalState {
  /** hash → how many rows with it are in the database */
  done: Map<string, number>
  open: { hashes: string[]; key: string } | null
}

export function readJournal(text: string): JournalState {
  const st: JournalState = { done: new Map(), open: null }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let e: Event
    try {
      e = JSON.parse(line) as Event
    } catch {
      continue // a line cut off by a crash: written before the request, which was then never sent
    }
    if (e.b) st.open = { hashes: e.b, key: e.k ?? '' }
    else if (e.d) {
      for (const h of e.d) st.done.set(h, (st.done.get(h) ?? 0) + 1)
      st.open = null
    } else if (e.x) st.open = null
  }
  return st
}

/** Rows still to add: each earlier row of the journal covers one row with the same content. */
export function remaining(rows: InputRow[], done: Map<string, number>): InputRow[] {
  const left = new Map(done)
  return rows.filter((r) => {
    const n = left.get(r.hash) ?? 0
    if (n > 0) left.set(r.hash, n - 1)
    return n === 0
  })
}

const KEEP_MS = 90 * 24 * 3600_000

/** One journal per server, database and file; piped input is known by its content. */
export function journalFile(server: string, collectionId: string, source: string): string {
  return homeFile('add-rows', `${createHash('sha256').update([server, collectionId, source].join('\n')).digest('hex').slice(0, 24)}.jsonl`)
}

export function load(file: string): JournalState {
  try {
    return readJournal(readFileSync(file, 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    return readJournal('')
  }
}

/** The rows of an earlier batch as they are in the file now, in the order sent; null when one is gone. */
export function rowsOf(hashes: string[], rows: InputRow[]): InputRow[] | null {
  const by = new Map(rows.map((r) => [r.hash, r]))
  const out = hashes.flatMap((h) => by.get(h) ?? [])
  return out.length === hashes.length ? out : null
}

export interface AddOptions {
  template: string
  /** pages every row was written from */
  from?: string[]
  /** forget what earlier runs of this file added */
  again: boolean
  /** what to do with a batch that got no answer and is not in the file as it was */
  unknown?: 'resend' | 'skip'
  say: (line: string) => void
}

export interface AddResult {
  added: number
  before: number
  notes: string[]
}

/** From this many batches on they are spread out: 24 a minute, half of the server's request limit. */
const PACED_FROM = 10
const PACE_MS = 2_500
/** Waits before a batch without an answer is sent again within the run. */
const RETRY_MS = [500, 3_000]

export async function addRows(mcp: Mcp, collectionId: string, file: string, rows: InputRow[], o: AddOptions): Promise<AddResult> {
  let release: () => void
  try {
    release = await lock(`${file}.lock`, 0)
  } catch (err) {
    if (err instanceof LockBusy) throw new CliError(EXIT.FAILED, `another add-rows of this file is still running (process ${err.pid}); wait for it, or stop it and run this again`)
    throw new CliError(EXIT.FAILED, `cannot write ${path.dirname(file)} (${(err as Error).message}); without it an interrupted run could not be continued. Nothing was added`)
  }
  try {
    if (o.again) rmSync(file, { force: true })
    prune(path.dirname(file))
    const log = (e: Event) => {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const fd = openSync(file, 'a', 0o600)
      try {
        appendFileSync(fd, `${JSON.stringify(e)}\n`)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    }
    const st = load(file)
    /** Send a batch begun in the journal, again if no answer comes. */
    const send = async (batch: InputRow[], hashes: string[], key: string, sentBefore: boolean): Promise<string[]> => {
      let unanswered = sentBefore
      for (let i = 0; ; i++) {
        try {
          const r = await writeRows(mcp, collectionId, batch, o.template, key, o.from)
          log({ d: hashes })
          for (const h of hashes) st.done.set(h, (st.done.get(h) ?? 0) + 1)
          return r.notes
        } catch (err) {
          if (!(err instanceof CliError)) throw err
          unanswered ||= err.uncertain
          if (unanswered && err.exit === EXIT.NETWORK && i < RETRY_MS.length) {
            await sleep(RETRY_MS[i])
            continue
          }
          if (!unanswered) log({ x: hashes })
          const there = [...st.done.values()].reduce((a, n) => a + n, 0)
          throw stopped(err, batch, Math.min(there, rows.length), rows.length, unanswered)
        }
      }
    }
    const notes: string[] = []
    if (st.open) {
      const { hashes, key } = st.open
      const batch = rowsOf(hashes, rows)
      if (o.unknown === 'resend') log({ x: hashes })
      else if (o.unknown === 'skip') {
        log({ d: hashes })
        for (const h of hashes) st.done.set(h, (st.done.get(h) ?? 0) + 1)
      } else if (!batch) {
        throw usage(`${hashes.length} rows of the earlier run got no answer, and the file has changed since, so they cannot be sent again as they were. Look in the database whether they are there, then run again with --skip-unknown (they are) or --resend (they are not)`)
      } else notes.push(...(await send(batch, hashes, key, true)))
    }

    const todo = remaining(rows, st.done)
    const before = rows.length - todo.length
    const paced = todo.length > PACED_FROM * BATCH
    if (paced) o.say(`adding ${todo.length} rows, about ${Math.ceil(((todo.length / BATCH) * PACE_MS) / 60_000)} min; if this is interrupted, run the same command again and it goes on where it stopped`)
    let added = 0
    while (added < todo.length) {
      const batch = nextBatch(todo, added)
      const hashes = batch.map((r) => r.hash)
      const began = Date.now()
      const key = randomUUID()
      log({ b: hashes, k: key })
      notes.push(...(await send(batch, hashes, key, false)))
      added += batch.length
      if (added < todo.length) {
        if (Math.floor(added / 1000) > Math.floor((added - batch.length) / 1000)) o.say(`${before + added} of ${rows.length}`)
        const rest = PACE_MS - (Date.now() - began)
        if (paced && rest > 0) await sleep(rest)
      }
    }
    return { added, before, notes }
  } finally {
    release()
  }
}

function stopped(err: CliError, batch: InputRow[], there: number, total: number, open: boolean): CliError {
  const at = batch.length > 1 ? `lines ${batch[0].line} to ${batch[batch.length - 1].line}` : `line ${batch[0].line}`
  return new CliError(
    err.exit,
    `stopped at ${at}: ${err.message}\n` +
      (open
        ? `${there} of ${total} rows are in the database for certain; these ${batch.length} got no answer. Run the same command again: it asks for them once more and adds none twice.`
        : `${there} of ${total} rows are in the database, none of these ${batch.length}. Run the same command again to go on; rows already added are not added twice.`),
    err.code,
  )
}

function prune(dir: string): void {
  try {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f)
      if (f.endsWith('.jsonl') && Date.now() - statSync(p).mtimeMs > KEEP_MS) rmSync(p, { force: true })
    }
  } catch {
    // tidying only
  }
}
