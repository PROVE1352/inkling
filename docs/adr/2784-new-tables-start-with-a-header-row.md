# 2784. New tables start with a header row

- Status: Accepted
- Date: 2026-12-25
- Amends: 1642 (tables from the slash menu had no header row)

## Context
A table from `/table` had no header row, but Markdown has no table without one: exports and agents read the first row as the header, and
after an agent's edit it was one on the page as well (KNOWN-ISSUES TABLE-2). Tables typed as `| a | b |` or pasted always had one.

## Decision
- `/table`, `/table 3x4` and "Insert table" make the first row a header row. Existing tables are not touched.
- The block menu and the table handles get BlockNote's switches for the header row and the header column (`tables.headers`), which were
  hidden, so the header can be turned off.

## Consequences
- A table whose header row was turned off still reads as before in Markdown: its first row becomes the header.
- A header column has no Markdown form either and is lost when an agent or the vault rewrites the table.
