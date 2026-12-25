# 2802. A number is not a tag

- Status: Accepted
- Date: 2026-12-25

## Context
`#191919` in a text (a color, an issue number) was a tag in the index, the page panel, query blocks and the web clipper.
Obsidian wants at least one character that is not a digit, so notes moved from there gained tags.

## Decision
- One rule in `packages/shared/src/tags.ts` for all four: letters, digits, `_`, `-` and `/`, not digits alone. `#y2026`,
  `#2026-plan`, `#2026/12` and `#2026년` are tags.
- `FROM #2026` is a syntax error that says why. A clip request with such a tag answers 400; the clip form marks it.
- Number-only tags in the index are deleted at every start by one statement, which finds nothing after the first. Reading every
  document again would do the same for more.
- Values of a page's `tags` property stay as written; `file.tags` leaves out the ones made of digits.

## Alternatives considered
- A migration: the same statement, but a restored older backup would bring the tags back.

## Consequences
- Someone who used `#2026` as a tag on purpose loses it from the tag list; the text is unchanged.
