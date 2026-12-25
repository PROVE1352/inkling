import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'

/**
 * `~/.inkling/`: the AI connection (`agent.json`) and what the AI commands remember between runs
 * (docs/adr/2620-*). `~/.inkling.json` stays the person's own config, untouched by the AI side.
 */
export const homeDir = () => path.join(homedir(), '.inkling')
export const homeFile = (...parts: string[]) => path.join(homeDir(), ...parts)

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

export function readJson<T>(file: string): T | null {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** Whole file or nothing, readable by the owner only: a temporary file in the same folder, renamed over it. */
export function writePrivate(file: string, body: string): void {
  ensureDir(path.dirname(file))
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' })
    chmodSync(tmp, 0o600)
    renameSync(tmp, file)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
  // in a container without an init a killed process stays in the table as a zombie
  try {
    return !/^\d+ \(.*\) [ZX] /s.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  } catch {
    return true // not Linux
  }
}

/** A holder shows that it is there this often; one that has not for STALE_MS is gone (its number may belong to another program by now). */
const BEAT_MS = 10_000
const STALE_MS = 60_000

export class LockBusy extends Error {
  constructor(
    public readonly file: string,
    public readonly pid: number,
  ) {
    super(`locked by process ${pid}`)
  }
}

/** Take a lock file; the returned function gives it back. One left by a process that is gone is taken over. */
export async function lock(file: string, waitMs: number): Promise<() => void> {
  ensureDir(path.dirname(file))
  const until = Date.now() + waitMs
  for (;;) {
    try {
      const fd = openSync(file, 'wx', 0o600)
      writeSync(fd, String(process.pid))
      closeSync(fd)
      const beat = setInterval(() => {
        try {
          const now = new Date()
          utimesSync(file, now, now)
        } catch {
          // the next one may work
        }
      }, BEAT_MS)
      beat.unref()
      return () => {
        clearInterval(beat)
        rmSync(file, { force: true })
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    let pid = 0
    let age = 0
    try {
      pid = Number(readFileSync(file, 'utf8')) || 0
      age = Date.now() - statSync(file).mtimeMs
    } catch {
      continue // given back just now
    }
    // an empty file is a lock being written; only an old one is left over
    if (pid ? !alive(pid) || age > STALE_MS : age > 5_000) {
      rmSync(file, { force: true })
      continue
    }
    if (Date.now() >= until) throw new LockBusy(file, pid)
    await sleep(50)
  }
}
