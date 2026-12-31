/**
 * Text that leaves the app for a lock screen, a mail or a button (docs/adr/3074-*): one line, without characters
 * that are not seen. React and the mail builder escape markup; what is left is text that looks like something else,
 * or that says more than it shows: a picked option is posted in the person's name, and another agent reads all of it.
 *
 * By Unicode property, not by a list: every control, format, private and unassigned character (C) and everything a
 * font is told not to draw (Default_Ignorable: variation selectors, tag characters, Hangul fillers), and the few
 * blank glyphs that are neither. A joiner or a variation selector stays only inside an emoji sequence that Unicode
 * recommends (families, skin tones, flags, hearts, keycaps).
 */
const BLANK = String.raw`\u2800\uFFFC\u{1D159}\u{16FE4}\u{13441}\u{13442}`
const HIDDEN = String.raw`[\p{C}\p{Default_Ignorable_Code_Point}${BLANK}]`
const UNSEEN = new RegExp(String.raw`(\p{RGI_Emoji})|[${HIDDEN}--[\t\n\r]]`, 'gv')
const ALL_HIDDEN = new RegExp(HIDDEN, 'gv')
/** Spaces of every width and controls: as one ordinary space they carry nothing. */
const SPACES = /[\s\u0000-\u001F\u007F-\u009F]+/g

/** Removes characters that are not seen; line breaks and tabs stay. */
export function withoutUnseen(s: string): string {
  return s
    .replace(/[\v\f\u0085\u2028\u2029]/g, '\n')
    .replace(/[^\S\t\n\r]|[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g, ' ')
    .replace(UNSEEN, '$1')
}

/** One line of visible text. */
export function plainLine(s: string): string {
  return s.replace(SPACES, ' ').replace(UNSEEN, '$1').replace(/ {2,}/g, ' ').trim()
}

/** What the eye tells apart: equal for two texts that look the same, '' for one that shows nothing. */
export function looksLike(s: string): string {
  const k = plainLine(s.replace(SPACES, ' ').replace(ALL_HIDDEN, '').normalize('NFKC')).toLowerCase()
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(k) ? k : ''
}

// Endings of file names that people write in a sentence; many are top level domains as well (README.md).
const FILE_ENDING = /\.(?:md|txt|json|ya?ml|toml|csv|tsv|pdf|docx?|xlsx?|pptx?|hwpx?|png|jpe?g|gif|svg|webp|mp[34]|html?|css|[cm]?[jt]sx?|py|rb|rs|go|java|kt|swift|cpp|hpp|sh|sql|db|env|log|zip)$/i
const ADDRESS =
  /(?:[a-z][a-z0-9+.-]{1,20}:\/\/|mailto:|www\.)\S+|(?:[\p{L}\p{N}._+-]{1,64}@)?(?:[\p{L}\p{N}][\p{L}\p{N}-]{0,62}\.){1,8}[a-z]{2,24}(?![a-z0-9-])(?::\d{1,5})?(?:\/\S*|[?#]\S+)?/giu

/**
 * The text with `mark` in the place of every address. A phone and a mail program turn an address into something to
 * press, and a question on a lock screen comes in the name of the reader's own AI.
 */
export function withoutAddresses(s: string, mark: string): string {
  return s.replace(ADDRESS, (m) => (FILE_ENDING.test(m) && !/[/@]|^www\./i.test(m) ? m : mark))
}
