/**
 * The text with each half of a surrogate pair (what a cut emoji leaves) as U+FFFD. UTF-8 and jsonb cannot hold a half, and the HTML parser
 * throws on two of them. In Node since 20; the libraries of our TypeScript target do not list it yet.
 */
export const wellFormed = (text: string): string => (text as string & { toWellFormed(): string }).toWellFormed()

const SURROGATE = /\\u[dD][89a-fA-F][0-9a-fA-F]{2}/g
const isLow = (json: string, at: number) => /^\\u[dD][c-fC-F][0-9a-fA-F]{2}/.test(json.slice(at, at + 6))

/**
 * JSON text in which each escaped half of a surrogate pair is \ufffd, in values and in names of properties, at any depth. In a body that was UTF-8 a half
 * can only be written as an escape, so a text without one is looked through once and is the same string afterwards.
 */
export function wellFormedJson(json: string): string {
  let out = ''
  let from = 0
  SURROGATE.lastIndex = 0
  for (let m = SURROGATE.exec(json); m; m = SURROGATE.exec(json)) {
    const at = m.index
    let b = at
    while (b > from && json[b - 1] === '\\') b--
    if ((at - b) % 2) continue // the backslash itself is escaped: these are six letters
    if (!isLow(json, at) && isLow(json, at + 6)) {
      SURROGATE.lastIndex = at + 12 // a whole pair
      continue
    }
    out += json.slice(from, at) + '\\ufffd'
    from = at + 6
  }
  return from ? out + json.slice(from) : json
}

/** JSON that a jsonb column takes, whatever the strings in it were cut from. */
export const jsonbText = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (typeof v === 'string' ? wellFormed(v) : v))
