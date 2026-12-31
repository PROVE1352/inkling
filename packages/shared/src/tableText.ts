/** How many lines one row may go on over. */
const MAX_LINES = 60

/**
 * Rows of a table that go on over several lines, put on one again with `<br>` (docs/adr/2956-*). The change log keeps
 * a line break inside a cell as it is, and so did Markdown written before 0.35.1 (with a `\` before it). For showing a
 * text, not for storing it: a line that begins with `|` and has no end is left alone.
 */
export function joinTableRows(text: string): string {
  if (!text.includes('|')) return text
  const lines = text.split('\n')
  const out: string[] = []
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) fence = !fence
    if (fence || !/^\s*\|/.test(line) || /\|\s*$/.test(line)) {
      out.push(line)
      continue
    }
    let end = i + 1
    while (end < lines.length && end - i < MAX_LINES && !/^\s*\|/.test(lines[end]) && !/\|\s*$/.test(lines[end])) end++
    // the end of the row, but not the start of the next one; a line of only `|` is an end
    const closes = end < lines.length && end - i < MAX_LINES && /\|\s*$/.test(lines[end]) && (!/^\s*\|/.test(lines[end]) || lines[end].trim() === '|')
    if (!closes) {
      out.push(line)
      continue
    }
    out.push(
      lines
        .slice(i, end + 1)
        .map((l, k, all) => (k < all.length - 1 ? l.replace(/\\$/, '') : l))
        .join('<br>'),
    )
    i = end
  }
  return out.join('\n')
}
