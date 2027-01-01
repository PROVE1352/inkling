import type { CollectionField } from '@inkling/shared'

/**
 * "Tell me when it has moved this much" (docs/adr/3224-*): what an agent says with a read of rows about the later changes of their properties it wants
 * to hear of. `Amount 10%; Price 500; Status`: a number that is that much away from what the agent knows, and any other property when it is not as the agent knows it.
 */
export interface TellRule {
  field: string
  /** Of a number: this far away, or this many percent. Neither: any change. */
  by?: number
  percent?: number
}

const MAX_RULES = 10
/** Those a change notice compares (unseen.ts): no person's name, link or computed value is one to wait for. */
const TYPES = new Set(['text', 'number', 'select', 'multiSelect', 'date', 'checkbox', 'url', 'email', 'phone'])

/** Null: not understood as a whole. A condition that is half right would keep back what the agent thinks it hears of. */
export function parseTellIf(text: string, fields: readonly Pick<CollectionField, 'id' | 'name' | 'type'>[]): TellRule[] | null {
  const named = (name: string) => {
    const n = name.trim().replace(/^"(.*)"$/, '$1').toLowerCase()
    const hits = n.startsWith('#') ? fields.filter((f) => f.id.toLowerCase() === n.slice(1)) : fields.filter((f) => f.name.trim().toLowerCase() === n)
    return hits.length === 1 && TYPES.has(hits[0].type) ? hits[0] : null
  }
  const out: TellRule[] = []
  for (const part of text.split(';').map((p) => p.trim()).filter(Boolean)) {
    // a name may end in a number itself
    const whole = named(part)
    const m = whole ? null : /^(.+?)\s+(\d+(?:\.\d+)?)\s*(%?)$/.exec(part)
    const field = whole ?? (m && named(m[1]))
    if (!field || out.some((r) => r.field === field.id)) return null
    if (!m) out.push({ field: field.id })
    else if (field.type !== 'number' || !(Number(m[2]) > 0)) return null
    else out.push({ field: field.id, ...(m[3] ? { percent: Number(m[2]) } : { by: Number(m[2]) }) })
  }
  return out.length && out.length <= MAX_RULES ? out : null
}

const numberOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)

/** Of a number the number itself, of anything else only what it takes to see that it is another one. */
export const baseOf = (r: TellRule, value: unknown, state: string): unknown => (r.by === undefined && r.percent === undefined ? state : numberOf(value))

/** `base`: what the agent knows, as `baseOf` keeps it. An empty cell is no number: from and to it is a change. */
export function movedEnough(r: TellRule, base: unknown, value: unknown, state: string): boolean {
  if (r.by === undefined && r.percent === undefined) return base !== state
  const [a, b] = [base as number | null, numberOf(value)]
  if (a === null || b === null) return a !== b
  const moved = Math.abs(b - a)
  // 0.1 + 0.2: what is exactly the amount counts
  const enough = r.by ?? (Math.abs(a) * r.percent!) / 100
  return moved > 0 && moved >= enough - Math.abs(enough) * 1e-9
}
