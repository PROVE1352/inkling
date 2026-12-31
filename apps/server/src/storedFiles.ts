import { randomUUID } from 'node:crypto'
import { open, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { db, pgCode } from './db/index'
import { files } from './db/schema'
import { env } from './env'
import { errorText } from './errors'
import { uploadPath } from './fileSend'

/**
 * The one way a file gets into `uploads` (docs/adr/3190-*): its bytes are in place, under the id the row will
 * have, before the row is made. Whatever breaks in between leaves a file nobody names, never a row whose file is missing.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type NewFile = Omit<typeof files.$inferInsert, 'id' | 'createdAt'>

/** A new path beside the final one for bytes that are still arriving; what a killed server leaves there goes at the next start (index.ts). */
export const tempUploadPath = (): string => uploadPath(`.upload-${randomUUID()}`)

const remove = (p: string): Promise<void> => rm(p, { force: true }).catch(() => {})

/** On the disk, not only in its cache. A filesystem that cannot do this keeps working as it always did; a full or broken disk is an error. */
async function sync(p: string, flags: 'r+' | 'r'): Promise<void> {
  let handle: import('node:fs/promises').FileHandle | undefined
  try {
    handle = await open(p, flags)
    await handle.sync()
  } catch (err) {
    if (['EIO', 'ENOSPC', 'EDQUOT', 'ENOENT'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err
  } finally {
    await handle?.close().catch(() => {})
  }
}

class Undo extends Error {
  constructor(readonly inserted: boolean) {
    super('undone on purpose')
  }
}

const ASK_AGAIN_MS = [0, 300, 1500]

/**
 * Did the row of a COMMIT without an answer get in? A SELECT would not see a transaction that is still ending. An insert
 * of the same id waits for it, and then either finds the row or could have been the first (and is taken back).
 * null = the database does not say.
 */
async function rowIsThere(id: string, row: NewFile): Promise<boolean | null> {
  for (const ms of ASK_AGAIN_MS) {
    if (ms) await new Promise((r) => setTimeout(r, ms))
    try {
      await db.transaction(async (tx) => {
        const mine = await tx.insert(files).values({ ...row, id }).onConflictDoNothing({ target: files.id }).returning({ id: files.id })
        throw new Undo(mine.length > 0)
      })
    } catch (err) {
      if (err instanceof Undo) return !err.inserted
      if (pgCode(err) === '23503') return false // no row in the way, and its workspace or page is gone by now
    }
  }
  return null
}

/**
 * Makes the finished file `tmp` (from tempUploadPath) an uploaded file and returns its id. `before` runs in the row's
 * transaction (limits). On an error neither the file nor the row stays, with one exception: when the connection
 * broke during the COMMIT and the database cannot be asked, the file stays, because the row may be there.
 */
export async function keepFile(tmp: string, row: NewFile, before?: (tx: Tx) => Promise<void>): Promise<string> {
  const id = randomUUID()
  const dest = uploadPath(id)
  let committing = false // before that, no COMMIT was sent and none will be (db/txEnd.ts)
  try {
    await sync(tmp, 'r+')
    await rename(tmp, dest)
    await sync(path.dirname(dest), 'r')
    await db.transaction(async (tx) => {
      await before?.(tx)
      await tx.insert(files).values({ ...row, id })
      committing = true
    })
  } catch (err) {
    const there = committing ? await rowIsThere(id, row) : false
    if (there) return id // only the answer was lost
    if (there === null) console.warn(`[inkling] upload ${id}: the database did not say whether it was saved; its file stays (${errorText(err)})`)
    else await Promise.all([remove(tmp), remove(dest)])
    throw err
  }
  return id
}

/** keepFile for bytes that `write` puts at the path it is given. */
export async function storeFile(write: (tmp: string) => Promise<void>, row: NewFile): Promise<string> {
  const tmp = tempUploadPath()
  try {
    await write(tmp)
  } catch (err) {
    await remove(tmp)
    throw err
  }
  return keepFile(tmp, row)
}

const FILE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** A file this young may be waiting for its row. */
const STRAY_AGE_MS = 60 * 60_000

/** Files in `uploads` no row names. Only counted, for the admin status: nothing deletes them by itself. */
export async function strayFiles(now = Date.now()): Promise<{ files: number; bytes: number }> {
  const dir = path.join(env.dataDir, 'uploads')
  const all = await readdir(dir).catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? [] : Promise.reject(err))) // nothing uploaded yet
  const names = new Set(all.filter((n) => FILE_ID.test(n)))
  for (const r of await db.select({ id: files.id }).from(files)) names.delete(r.id)
  const out = { files: 0, bytes: 0 }
  for (const n of names) {
    const st = await stat(path.join(dir, n)).catch(() => null) // deleted meanwhile
    if (!st?.isFile() || now - st.mtimeMs < STRAY_AGE_MS) continue
    out.files++
    out.bytes += st.size
  }
  return out
}
