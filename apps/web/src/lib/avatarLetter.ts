/**
 * The character a workspace's avatar shows: the first letter or digit of its name, whole. Names typed on a
 * Mac may arrive decomposed ("김" as three jamo, whose first alone draws nothing) and names pasted from a
 * chat may start with an invisible character; both used to leave the square empty.
 */
export function avatarLetter(name: string): string {
  const s = name.normalize('NFC')
  const letter = /[\p{L}\p{N}]/u.exec(s)?.[0]
  if (letter) return letter.toUpperCase()
  const seen = s.replace(/[\p{C}\p{Z}\p{M}\u{3164}\u{ffa0}]/gu, '')
  return Array.from(seen)[0] ?? '?'
}
