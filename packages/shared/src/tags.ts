// What a `#tag` in a text is (docs/adr/2802-*): one rule for the server's tag index, the page panel, query
// blocks and the web clipper. Letters, digits, `_`, `-` and `/` (nested tags), at least one of them not a
// digit, as in Obsidian: `#191919` is a color or an issue number, `#y2026`, `#2026-plan` and `#2026/12` are tags.

export const TAG_CHAR_RE = /[\p{L}\p{N}_/-]/u

/** Every tag of a text: `#` at its start or after a space. Group 2 is the name. A new regex each time (`g` keeps state). */
export const tagPattern = (): RegExp => /(^|\s)#(?![0-9]+(?![\p{L}\p{N}_/-]))([\p{L}\p{N}_/-]+)/gu

/** Is this, without the `#`, the name of a tag? */
export const isTagName = (s: string): boolean => /^[\p{L}\p{N}_/-]+$/u.test(s) && !/^[0-9]+$/.test(s)
