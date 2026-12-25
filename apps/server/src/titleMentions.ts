import { particleFamily } from './context/rank'

/**
 * Titles written in a text without a link (docs/adr/2631-*): string matching only, no model.
 *
 * Text and titles are compared as words (NFKC, lower case, runs of letters and digits), so punctuation
 * and spacing do not matter and a match always starts and ends at a word boundary. The last word may
 * carry a Korean particle that fits its final sound ("소금창고에서", "Orchid에서"), as in the agent search
 * (docs/adr/2183-*).
 *
 * Which titles count at all is decided here (mentionKey); that a title belongs to exactly one page and
 * is not a common phrase is decided per viewer, from the pages that viewer sees (graphMentions.ts), so a
 * page someone cannot see never changes what they are shown.
 */

/** pages.aliases as strings; raw statements may hand jsonb over as text. */
export function aliasList(v: unknown): string[] {
  const list = typeof v === 'string' ? (JSON.parse(v) as unknown) : v
  return Array.isArray(list) ? list.filter((a): a is string => typeof a === 'string') : []
}

/** Longest title in words that is matched. */
export const MAX_TITLE_WORDS = 8
/** Shortest title: letters and digits, without spaces. Korean titles are shorter for the same meaning. */
const MIN_LETTERS = 5
const MIN_LETTERS_CJK = 4

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7a3]/
const WORDS = /[\p{L}\p{N}]+/gu
const HANGUL_LAST = /[\uac00-\ud7a3]$/

/**
 * Titles that are dates or numbers ("2026-12-24", "12월 24일 목요일", "Week 51", "3주차 회의", "Dec 24, 2026"):
 * daily and weekly notes, whose titles appear in every text that mentions a day.
 */
const DATE_WORD =
  /^(?:\d+(?:st|nd|rd|th|년|월|일|주|주차|차|회|회차|분기|시|분)?|[월화수목금토일]요일|[월화수목금토일]|week|day|month|year|q[1-4]|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|오전|오후|am|pm|daily|weekly|일지|일기|회의|회의록|meeting|notes?|log)$/

/** The words of a text as matched: NFKC, lower case. */
export function textWords(s: string): string[] {
  return s.normalize('NFKC').toLowerCase().match(WORDS) ?? []
}

/** Words of a title or alias joined by one space, or null when it is too short, a date or a number. */
export function mentionKey(title: string): string | null {
  const words = textWords(title)
  if (words.length === 0 || words.length > MAX_TITLE_WORDS) return null
  const letters = words.reduce((n, w) => n + [...w].length, 0)
  if (letters < (CJK.test(title) ? MIN_LETTERS_CJK : MIN_LETTERS)) return null
  if (words.every((w) => DATE_WORD.test(w))) return null
  return words.join(' ')
}

/** Particles by the word they may follow; every family together for a word that ends in a Latin letter or digit. */
const ALL_PARTICLES = new Set([...particleFamily('각'), ...particleFamily('가')].map((f) => f.slice(1)).filter(Boolean))
const SECOND = ['는', '은', '도', '만']

/** A word and what is left of it when a particle (or two) that fits is taken off. The word itself comes first. */
export function wordForms(word: string): string[] {
  if (!HANGUL_LAST.test(word)) return [word]
  const out = [word]
  const latin = /^([^\uac00-\ud7a3]+)([\uac00-\ud7a3]+)$/.exec(word)
  if (latin) {
    const tail = latin[2]
    if (ALL_PARTICLES.has(tail) || SECOND.some((s) => tail.endsWith(s) && ALL_PARTICLES.has(tail.slice(0, -s.length)))) out.push(latin[1])
    return out
  }
  const chars = [...word]
  for (let n = 1; n <= 3 && chars.length - n >= 2; n++) {
    const stem = chars.slice(0, -n).join('')
    const tail = chars.slice(-n).join('')
    const fits = particleFamily(chars[chars.length - n - 1]).map((f) => f.slice(1))
    if (fits.includes(tail) || SECOND.some((s) => tail.endsWith(s) && tail.length > s.length && fits.includes(tail.slice(0, -s.length)))) out.push(stem)
  }
  return out
}

/** Titles to look for: every key, and every shorter run of words a key starts with (to stop early). */
export interface TitleDictionary {
  keys: Set<string>
  prefixes: Set<string>
}

export function titleDictionary(keys: Iterable<string>): TitleDictionary {
  const d: TitleDictionary = { keys: new Set(), prefixes: new Set() }
  for (const k of keys) addTitle(d, k)
  return d
}

export function addTitle(d: TitleDictionary, key: string): void {
  if (d.keys.has(key)) return
  d.keys.add(key)
  for (let i = key.indexOf(' '); i >= 0; i = key.indexOf(' ', i + 1)) d.prefixes.add(key.slice(0, i))
}

/** Which keys of the dictionary the text holds, with how often. O(words x title words). */
export function findTitles(text: string, d: TitleDictionary): Map<string, number> {
  const hits = new Map<string, number>()
  const words = textWords(text)
  for (let i = 0; i < words.length; i++) {
    let run = ''
    for (let k = 0; k < MAX_TITLE_WORDS && i + k < words.length; k++) {
      const w = words[i + k]
      const start = run ? `${run} ` : ''
      for (const form of wordForms(w)) {
        const key = start + form
        if (d.keys.has(key)) {
          hits.set(key, (hits.get(key) ?? 0) + 1)
          break
        }
      }
      run = start + w
      if (!d.prefixes.has(run)) break
    }
  }
  return hits
}

/**
 * Drops a title that only occurs inside a longer one that is also there ("Deploy" in "Deploy runbook"):
 * it stays when it occurs more often than the longer ones hold it.
 */
export function outermost(hits: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>()
  for (const [key, n] of hits) {
    let inside = 0
    for (const [other, m] of hits) if (other.length > key.length && ` ${other} `.includes(` ${key} `)) inside += m
    if (n > inside) out.set(key, n)
  }
  return out
}

/**
 * Every run of up to MAX_TITLE_WORDS words of a short text that could be a title, as written there (lower
 * case, punctuation inside kept), for a comparison with
 * lower(title) in SQL: the last word also without its particle, and with the punctuation after it
 * ("budget (old)").
 */
export function rawTitleRuns(text: string, limit = 600): string[] {
  const s = text.normalize('NFC').toLowerCase()
  const at = [...s.matchAll(WORDS)].map((m) => [m.index!, m.index! + m[0].length] as const)
  const out = new Set<string>()
  for (let i = 0; i < at.length; i++) {
    for (let k = i; k < at.length && k < i + MAX_TITLE_WORDS; k++) {
      const [from, to] = [at[i][0], at[k][1]]
      if (k > i && at[k][0] - at[k - 1][1] > 3) break // too far apart to be one title
      const run = s.slice(from, to)
      if (!mentionKey(run)) continue
      out.add(run)
      const last = s.slice(at[k][0], to)
      for (const form of wordForms(last).slice(1)) out.add(run.slice(0, run.length - last.length) + form)
      const after = /^[^\p{L}\p{N}\s]{1,2}/u.exec(s.slice(to))
      if (after) out.add(run + after[0])
      if (out.size >= limit) return [...out]
    }
  }
  return [...out]
}
