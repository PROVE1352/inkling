import type { RevertChangeDTO } from '@inkling/shared'

/**
 * Text that a change brought from another place of the page (docs/adr/2936-*). Moving a paragraph to another section is
 * two rows of the change log: one section lost it, another gained it. Reverting only the second takes the paragraph out
 * of the page, whoever wrote it.
 */
export interface Removal {
  before: string
  after: string
}

/** A line without the mark of its block type: a paragraph may become a list item on its way. */
const bare = (line: string) => line.replace(/^\s*(?:[-*+>]|#{1,6}|\d+[.)]|\[[ xX]\])?\s*(?:\[[ xX]\]\s+)?/, '').trim()
const linesOf = (text: string) => text.split('\n').map(bare).filter(Boolean)
const wordsOf = (line: string) => line.split(/\s+/).filter(Boolean)
/** Share of the shorter line's words that the other one has too; from this on it is the same line, or a part of it. */
const ALIKE = 0.6
/** So many words that the page has nowhere else are not in both lines by chance. */
const MANY = 3

/**
 * The changes whose revert takes a line out of the page that one of `removals` (which stay) took from another place.
 * `left`: the lines the page has after the revert.
 */
export function bringsBack<T extends Pick<RevertChangeDTO, 'texts'>>(changes: T[], removals: Removal[], left: string[]): T[] {
  const lines = new Set(left.map(bare))
  const words = new Set(left.flatMap((l) => wordsOf(bare(l))))
  const gone = removals.flatMap((r) => {
    const after = new Set(linesOf(r.after))
    const afterWords = new Set([...after].flatMap(wordsOf))
    return linesOf(r.before)
      .filter((l) => !after.has(l))
      .map((line) => ({ line, words: new Set(wordsOf(line)), lost: new Set(wordsOf(line).filter((w) => !afterWords.has(w))) }))
  })
  if (!gone.length) return []
  const whole = new Set(gone.map((g) => g.line))
  const wasElsewhere = (line: string) => {
    if (lines.has(line)) return false
    if (whole.has(line)) return true
    const own = new Set(wordsOf(line))
    const lost = [...own].filter((w) => !words.has(w))
    if (!lost.length) return false
    return gone.some((g) => {
      const same = lost.filter((w) => g.lost.has(w)).length
      if (same === 0) return false
      const both = [...g.words].filter((w) => own.has(w)).length
      return same >= MANY || both >= ALIKE * Math.min(own.size, g.words.size)
    })
  }
  return changes.filter((c) => c.texts.some((t) => linesOf(t.now).some(wasElsewhere)))
}

/** The changes whose revert takes any line out of the page. */
export function takesOut(changes: RevertChangeDTO[], left: string[]): RevertChangeDTO[] {
  const lines = new Set(left.map(bare))
  return changes.filter((c) => c.texts.some((t) => linesOf(t.now).some((l) => !lines.has(l))))
}

/** One place of a change's revert, as text: it takes `now` out and puts `then` in. */
export interface Half {
  now: string
  then: string
}

/**
 * The places of `done` that hold one half of text which the change moved, while the other half is among `stays`
 * (someone edited there since): taking it out would lose it, putting it in would have it twice.
 * `left`: the lines the page has after the revert; `rest`: those it has now outside of all these places.
 */
export function loneHalves<T extends Half>(done: T[], stays: (Half & { there: string })[], left: string[], rest: string[]): T[] {
  const wanted = stays.map((s) => ({ before: s.then, after: s.there }))
  const kept = stays.flatMap((s) => {
    const then = new Set(linesOf(s.then))
    return linesOf(s.now).filter((l) => !then.has(l))
  })
  const keptLines = new Set(kept)
  const keptWords = kept.map((l) => new Set(wordsOf(l)))
  const restLines = new Set(rest.map(bare))
  const restWords = new Set(rest.flatMap((l) => wordsOf(bare(l))))
  // Words that the change took from the places that stay. One is enough: unlike with two rows of the log, it is known
  // that the same change put it here.
  const stayWords = new Set(stays.flatMap((s) => [...linesOf(s.now), ...linesOf(s.there)]).flatMap(wordsOf))
  const taken = new Set(stays.flatMap((s) => linesOf(s.then)).flatMap(wordsOf).filter((w) => !stayWords.has(w)))
  const leftWords = new Set(left.flatMap((l) => wordsOf(bare(l))))
  const losesWord = (h: Half) => taken.size > 0 && linesOf(h.now).flatMap(wordsOf).some((w) => taken.has(w) && !leftWords.has(w))
  const comesTwice = (h: Half) => {
    const now = new Set(linesOf(h.now))
    const nowWords = new Set([...now].flatMap(wordsOf))
    return linesOf(h.then).some((line) => {
      if (now.has(line) || restLines.has(line)) return false
      if (keptLines.has(line)) return true
      const own = new Set(wordsOf(line))
      return keptWords.some((k) => {
        const both = [...own].filter((w) => k.has(w))
        return both.length >= ALIKE * own.size && both.some((w) => !nowWords.has(w) && !restWords.has(w))
      })
    })
  }
  // Whole lines first. The caller asks again with these among `stays`, and then their words are not looked for elsewhere.
  const lines = done.filter((h) => bringsBack([{ texts: [h] }], wanted, left).length > 0 || comesTwice(h))
  return lines.length ? lines : done.filter(losesWord)
}
