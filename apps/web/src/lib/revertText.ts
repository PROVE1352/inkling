// The words that a revert takes away, or brings back, in one text (docs/adr/2936-*): `now` and `then` of a change side
// by side, each word marked when the other text does not have it, long stretches of unmarked text shortened.

export interface TextPart {
  s: string
  /** Not in the other text: it goes (in `now`) or comes back (in `then`). */
  marked: boolean
}

/** Pairs of words that are compared at most; longer texts are marked as a whole. */
const MAX_PAIRS = 400_000
/** Unmarked text longer than this is shortened, keeping what stands next to the marked words. */
const KEEP = 60
const MAX_PLAIN = 2 * KEEP + 40

const wordsOf = (s: string) => s.match(/\s+|[^\s]+/g) ?? []
const isSpace = (w: string) => /^\s+$/.test(w)

/** For each word of `a` and of `b`, whether the longest common sequence has it. */
function common(a: string[], b: string[]): [boolean[], boolean[]] {
  const inA = a.map(() => false)
  const inB = b.map(() => false)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) inA[head] = inB[head++] = true
  let endA = a.length
  let endB = b.length
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) inA[--endA] = inB[--endB] = true
  const n = endA - head
  const m = endB - head
  if (n * m > MAX_PAIRS) return [inA, inB]
  const w = m + 1
  const len = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[head + i] === b[head + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[head + i] === b[head + j]) inA[head + i++] = inB[head + j++] = true
    else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++
    else j++
  }
  return [inA, inB]
}

function parts(words: string[], has: boolean[]): TextPart[] {
  const out: TextPart[] = []
  for (const [i, s] of words.entries()) {
    // a space between two marked words is marked with them
    const marked = isSpace(s) ? i > 0 && i < words.length - 1 && !has[i - 1] && !has[i + 1] : !has[i]
    const last = out.at(-1)
    if (last?.marked === marked) last.s += s
    else out.push({ s, marked })
  }
  return out
}

function shorten(list: TextPart[]): TextPart[] {
  return list.map((p, i) => {
    if (p.marked || p.s.length <= MAX_PLAIN) return p
    const start = i > 0 ? p.s.slice(0, KEEP) : ''
    const end = i < list.length - 1 ? p.s.slice(-KEEP) : ''
    return { s: `${start}…${end}`, marked: false }
  })
}

/** What goes and what comes back; null when no word of that side is missing on the other. */
export function revertParts(now: string, then: string): { goes: TextPart[] | null; returns: TextPart[] | null } {
  const a = wordsOf(now)
  const b = wordsOf(then)
  const [inA, inB] = common(a, b)
  const side = (words: string[], has: boolean[]) => {
    const list = parts(words, has)
    return list.some((p) => p.marked && p.s.trim()) ? shorten(list) : null
  }
  return { goes: side(a, inA), returns: side(b, inB) }
}

/** The first `max` characters, and how many follow. */
export function firstOf(list: TextPart[], max: number): { list: TextPart[]; rest: number } {
  const total = list.reduce((n, p) => n + p.s.length, 0)
  if (total <= max * 1.2) return { list, rest: 0 }
  const out: TextPart[] = []
  let left = max
  for (const p of list) {
    if (left <= 0) break
    out.push({ ...p, s: p.s.slice(0, left) })
    left -= p.s.length
  }
  return { list: out, rest: total - max }
}
