export type Counts = { words: number; chars: number }

/** Words (runs without spaces) and characters (line breaks not counted) of a page's plain text. */
export function countText(text: string): Counts {
  const trimmed = text.trim()
  return {
    words: trimmed ? trimmed.split(/\s+/).length : 0,
    chars: text.replace(/\n/g, '').length,
  }
}
