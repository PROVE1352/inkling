# 3120. Plain tables are written as Markdown without a DOM

- Status: Accepted
- Date: 2026-12-27

## Context
The page a team used most had 12 tables, 99 rows of 7 columns, 13,000 characters. Turning it into Markdown took about 280 ms, and
that is what a version preview, a comparison (twice) and every whole read of an agent wait for. Measured step by step on an invented page
of that size: decoding the Yjs state 5 ms, the line diff 5 ms, the injection scan 6 ms, BlockNote's Markdown writer 275 ms. It builds the
HTML of every block in JSDOM, prints it and parses it again; for a table that is about four DOM nodes a cell, twice.

## Decision
`md/tableText.ts` writes a top-level table from its cells when it knows for certain what BlockNote writes: cells of text, with at most one
style on a piece of text, and links to ordinary addresses. The table goes through BlockNote as one word and that word becomes the
table's lines afterwards, so everything around it (lists, blank lines, notation, math, line breaks in cells) is as before.

Merged cells, two styles on one piece of text, pictures, control characters, unusual addresses, tables under a list item: BlockNote writes
those, as before. A test compares the two over 1,500 random tables, character for character.

## Alternatives considered
- **Keep the Markdown per block**: the first read of every page and every changed table stay slow, and it is one more thing in memory.
- **Convert in worker threads**: other requests would not wait, but the conversion would take as long as before, and every worker holds its
  own JSDOM and editor (about 100 MB).
- **Write all blocks without BlockNote**: most of them cost half a millisecond, and nested lists, toggles and quotes have many rules.

## Consequences
- Markdown does not change, so page and section versions do not either.
- An update of BlockNote that writes tables differently fails the test. Then this file changes with it, or goes.
