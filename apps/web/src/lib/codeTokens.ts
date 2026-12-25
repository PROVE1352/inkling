// What coloring a block of code comes to (docs/adr/2806-*): stretches of the text and their style, in both
// themes. Shiki fills it in inside a worker (codeWorker.ts); the page only cuts the text by it. No DOM, no Shiki.

/** A line this long is not read: minified code and data, where color says nothing. */
export const MAX_LINE = 1_000
/** Longer code keeps its one color. */
export const MAX_CODE = 100_000
/** …and so does code that would become more spans than this: drawing them holds up the page. */
export const MAX_RUNS = 30_000

/** `runs` holds from, to, style for each stretch, in order; what lies between them has no style. */
export interface Colors {
  runs: Uint32Array
  /** `--shiki-light:#…;--shiki-dark:#…` */
  styles: string[]
}

export type Token = { content: string; htmlStyle: string }
type ShikiToken = { content: string; offset: number; htmlStyle?: string | Record<string, string> }
export type Highlighter = {
  getLoadedLanguages(): string[]
  loadLanguage(lang: never): Promise<void>
  codeToTokens(code: string, options: never): { tokens: ShikiToken[][] }
}

/** Runs the grammar: for as long as it likes, so only in the worker, which can be stopped. */
export function readCode(h: Highlighter, code: string, lang: string): Colors | null {
  const { tokens } = h.codeToTokens(code, {
    lang,
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: false,
    tokenizeMaxLineLength: MAX_LINE,
    tokenizeTimeLimit: 0, // Shiki's own limit colors the rest of the line wrongly
  } as never)
  const styles: string[] = []
  const index = new Map<string, number>()
  const runs: number[] = []
  for (const line of tokens) {
    for (const t of line) {
      const css = typeof t.htmlStyle === 'object' ? Object.entries(t.htmlStyle).filter(([k]) => k.startsWith('--shiki-')).map(([k, v]) => `${k}:${v}`).join(';') : ''
      if (!css || !t.content) continue
      let i = index.get(css)
      if (i === undefined) {
        i = styles.length
        index.set(css, i)
        styles.push(css)
      }
      const n = runs.length
      if (n && runs[n - 2] === t.offset && runs[n - 1] === i) runs[n - 2] = t.offset + t.content.length
      else runs.push(t.offset, t.offset + t.content.length, i)
    }
  }
  return runs.length <= MAX_RUNS * 3 ? { runs: Uint32Array.from(runs), styles } : null
}

/** The text cut by its colors, line by line as Shiki does it; an empty style where there is none. */
export function toLines(code: string, { runs, styles }: Colors): Token[][] {
  const lines: Token[][] = []
  let r = 0
  let at = 0
  for (const text of code.split('\n')) {
    const end = at + text.length
    const line: Token[] = []
    while (at < end) {
      while (r < runs.length && runs[r + 1] <= at) r += 3
      const from = r < runs.length ? runs[r] : end
      const to = from > at ? Math.min(from, end) : Math.min(runs[r + 1], end)
      line.push({ content: code.slice(at, to), htmlStyle: from > at ? '' : styles[runs[r + 2]] })
      at = to
    }
    lines.push(line)
    at = end + 1
  }
  return lines
}

/** How many characters two texts share at the start and, after those, at the end. */
export function shared(a: string, b: string): [start: number, end: number] {
  const most = Math.min(a.length, b.length)
  let start = 0
  while (start < most && a.charCodeAt(start) === b.charCodeAt(start)) start++
  let end = 0
  while (end < most - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) end++
  return [start, end]
}

/**
 * The colors of a text for the same text after an edit, until its own are here: nothing flickers while someone
 * types. New characters take the color of what they were typed into or after.
 */
export function carry(old: string, colors: Colors, code: string): Colors {
  const [start, end] = shared(old, code)
  const stop = code.length - end
  const shift = code.length - old.length
  const cut = old.length - end
  const nl = code.indexOf('\n', start)
  const typed = nl >= 0 && nl < stop ? nl : stop
  const runs: number[] = []
  for (let i = 0; i < colors.runs.length; i += 3) {
    const [from, to, style] = colors.runs.subarray(i, i + 3)
    if (from < start && to > cut && typed === stop) {
      runs.push(from, to + shift, style)
      continue
    }
    if (from < start) runs.push(from, to >= start ? typed : to, style)
    if (to > cut) runs.push(Math.max(from, cut) + shift, to + shift, style)
  }
  return { runs: Uint32Array.from(runs), styles: colors.styles }
}
