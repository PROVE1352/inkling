# 2956. A line break in a table cell is written `<br>`

- Status: Accepted
- Date: 2026-12-27

## Context
A row of a Markdown table is one line. BlockNote's exporter wrote a line break inside a cell as `\` and a real line break, which ends the row: the rest of the
cell stood below the table as text. Every Markdown of a page came out like that: exports, vault sync, the text agents read, version previews. Read back, a row was
two rows, so an agent that rewrote such a table broke it.

## Decision
- `blocksToMarkdown` writes the break as `<br>`, outside of bold text and code. The parser read `<br>` as a line break already.
- The change log keeps its own light text with the real break, because the hash of a section is made of it. Where a person sees it, `joinTableRows` puts the row on
  one line again; it also mends Markdown written before.

## Alternatives considered
- **A space instead of the break**: the text of the cell would change by being read and written back.
- **An HTML table when a cell has a break**: three to four times the tokens for an agent, and no line of it can be patched.

## References
- apps/server/src/md/convert.ts, packages/shared/src/tableText.ts
- 2955, 1500
