import { existsSync, fstatSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CliError, EXIT, usage } from './errors'
import type { Flags } from './flags'
import type { ToolImage } from './mcp'

/** The server's estimate (apps/server/src/context/tokens.ts): ASCII 1/4, Hangul/CJK 1, other 1/2. */
export function estimateTokens(s: string): number {
  let ascii = 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) ascii++
    else if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3040 && c <= 0x30ff) || (c >= 0x3130 && c <= 0x318f) || (c >= 0x4e00 && c <= 0x9fff)) cjk++
    else if (c >= 0xdc00 && c <= 0xdfff) continue
    else other++
  }
  return Math.ceil(ascii / 4 + cjk + other / 2)
}

export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export const note = (line: string) => void process.stderr.write(`${line}\n`)

/** Where a command's result goes: the screen, or with --out a file and one line about it. */
export class Output {
  readonly json: boolean
  readonly out: string | undefined

  constructor(f: Flags) {
    this.json = f.bool('json')
    this.out = f.str('out')
    // before anything is sent: a write that worked must not end in "cannot save the answer"
    if (this.out !== undefined) {
      const dir = path.dirname(path.resolve(this.out))
      if (!this.out || !existsSync(dir)) throw usage(`--out: no folder ${dir}`)
      if (existsSync(this.out) && !statSync(this.out).isFile()) throw usage(`--out: ${this.out} is not a file`)
    }
  }

  /** `text` for reading, `data` for --json (default: the text itself under "text"). */
  result(text: string, data?: Record<string, unknown>, extra?: string): void {
    const body = this.json ? JSON.stringify({ ok: true, ...(data ?? { text }) }) : text
    if (this.out === undefined) {
      process.stdout.write(`${body}\n`)
      return
    }
    const s = body.endsWith('\n') ? body : `${body}\n`
    writeFileSync(this.out, s)
    this.saved(Buffer.byteLength(s), `, ~${estimateTokens(s)} tokens`, this.out, extra)
  }

  private saved(bytes: number, detail: string, file: string, extra?: string): void {
    if (this.json) process.stdout.write(`${JSON.stringify({ ok: true, saved: path.resolve(file), bytes, ...(extra ? { note: extra } : {}) })}\n`)
    else process.stdout.write(`Saved ${size(bytes)}${detail} to ${file}${extra ? `\n${extra}` : ''}\n`)
  }

  /** Pictures never go to the screen; the first takes the --out name, more get -2, -3 before the extension. */
  images(list: ToolImage[], text: string): void {
    const { dir, name, ext } = path.parse(this.out ?? '')
    const files = list.map((img, i) => {
      const bytes = Buffer.from(img.data, 'base64')
      const file = this.out === undefined ? null : i === 0 ? this.out : path.join(dir, `${name}-${i + 1}${ext}`)
      if (file) writeFileSync(file, bytes)
      return { mimeType: img.mimeType, bytes: bytes.length, saved: file && path.resolve(file) }
    })
    const lines = files.map((f) => (f.saved ? `Saved ${size(f.bytes)}, ${f.mimeType} to ${f.saved}` : `[${f.mimeType}, ${size(f.bytes)}: not shown; --out <file> saves it]`))
    process.stdout.write(`${this.json ? JSON.stringify({ ok: true, text, images: files }) : [text, ...lines].join('\n')}\n`)
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

export function decodeUtf8(b: Buffer, what: string): string {
  try {
    return utf8.decode(b) // drops a BOM
  } catch {
    throw usage(`${what} is not UTF-8 text; convert it first (Korean Excel files: iconv -f cp949 -t utf-8)`)
  }
}

export function readInputFile(file: string): Buffer {
  try {
    const st = statSync(file)
    if (st.isDirectory()) throw usage(`${file} is a folder`)
    return readFileSync(file)
  } catch (err) {
    if (err instanceof CliError) throw err
    throw usage(`cannot read ${file} (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`)
  }
}

/** How long to wait for the first byte when nothing says that input is coming. */
const FIRST_BYTE_MS = 5_000

/**
 * All of stdin. `cmd | inklingctl …` and `< file` are read to the end however long that takes. A
 * terminal is refused. Anything else (the open, empty stdin many agent shells pass on) gets a few
 * seconds, so a forgotten body is an error instead of a hang.
 */
export async function readStdin(what: string): Promise<Buffer> {
  if (process.stdin.isTTY) throw usage(`${what} is read from stdin: pipe it in, or pass --file <path>`)
  let sure = false
  try {
    const st = fstatSync(0)
    sure = st.isFIFO() || st.isFile()
  } catch {
    throw usage(`${what} is read from stdin, which is closed; pass --file <path>`)
  }
  const chunks: Buffer[] = []
  return new Promise<Buffer>((resolve, reject) => {
    const timer = sure
      ? undefined
      : setTimeout(() => {
          process.stdin.destroy()
          reject(usage(`nothing came on stdin; pipe ${what} in, or pass --file <path>`))
        }, FIRST_BYTE_MS)
    process.stdin.on('data', (c: Buffer) => {
      clearTimeout(timer)
      chunks.push(c)
    })
    process.stdin.on('error', (e) => {
      clearTimeout(timer)
      reject(new CliError(EXIT.USAGE, `cannot read stdin: ${e.message}`))
    })
    process.stdin.on('end', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks))
    })
  })
}

/** A page or section body: --file, or stdin. Never empty, so a failed command before the pipe writes nothing. */
export async function readBody(f: Flags): Promise<string> {
  const file = f.str('file')
  const text = file !== undefined && file !== '-' ? decodeUtf8(readInputFile(file), file) : decodeUtf8(await readStdin('the Markdown'), 'stdin')
  if (!text.trim()) throw usage(`the Markdown is empty${file ? ` (${file})` : ''}; nothing was written`)
  return text
}
