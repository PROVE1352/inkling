import { usage } from './errors'

/** What a command takes. Everything else is refused, so a mistyped flag is never silently ignored. */
export interface FlagSpec {
  /** `--name value` or `--name=value` */
  value?: readonly string[]
  /** like `value`, may be given several times */
  multi?: readonly string[]
  bool?: readonly string[]
}

export interface Flags {
  pos: string[]
  str: (name: string) => string | undefined
  all: (name: string) => string[]
  bool: (name: string) => boolean
  int: (name: string, min: number, max: number) => number | undefined
}

/** Flags every AI command takes. */
const COMMON: Required<FlagSpec> = { value: ['server', 'out'], multi: [], bool: ['json'] }

export function parseFlags(argv: string[], spec: FlagSpec = {}): Flags {
  const value = new Set([...COMMON.value, ...(spec.value ?? [])])
  const multi = new Set(spec.multi ?? [])
  const bool = new Set([...COMMON.bool, ...(spec.bool ?? [])])
  const got = new Map<string, string[]>()
  const on = new Set<string>()
  const pos: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === '--') {
      pos.push(...argv.slice(i + 1))
      break
    }
    if (!t.startsWith('--')) {
      pos.push(t)
      continue
    }
    const eq = t.indexOf('=')
    const name = t.slice(2, eq > 0 ? eq : undefined)
    if (bool.has(name)) {
      if (eq > 0) throw usage(`--${name} takes no value`)
      on.add(name)
      continue
    }
    if (!value.has(name) && !multi.has(name)) {
      const known = [...value, ...multi, ...bool].sort().map((k) => `--${k}`)
      throw usage(`unknown option --${name}; this command takes ${known.join(' ')}`)
    }
    let v: string | undefined
    if (eq > 0) v = t.slice(eq + 1)
    else v = argv[++i]
    // a value that looks like an option is a forgotten value: --section --file x
    if (v === undefined || (eq < 0 && /^--[a-z]/.test(v))) throw usage(`--${name} needs a value (for one starting with --, write --${name}=…)`)
    if (got.has(name) && !multi.has(name)) throw usage(`--${name} is given twice`)
    got.set(name, [...(got.get(name) ?? []), v])
  }
  return {
    pos,
    str: (n) => got.get(n)?.[0],
    all: (n) => got.get(n) ?? [],
    bool: (n) => on.has(n),
    int: (n, min, max) => {
      const raw = got.get(n)?.[0]
      if (raw === undefined) return undefined
      const x = Number(raw)
      if (!Number.isInteger(x) || x < min || x > max) throw usage(`--${n} takes a whole number from ${min} to ${max}`)
      return x
    },
  }
}

/** The one positional a command needs; more than one is usually a title without quotes. */
export function onePos(f: Flags, what: string): string {
  if (f.pos.length === 0 || !f.pos[0].trim()) throw usage(`missing ${what}`)
  if (f.pos.length > 1) throw usage(`expected one ${what}, got ${f.pos.length}; put a title with spaces in quotes`)
  return f.pos[0].trim()
}
