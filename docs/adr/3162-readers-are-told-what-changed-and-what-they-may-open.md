# 3162. Readers are told whether the sources changed, and only of those they may open

- Status: Accepted (extends [3160](3160-a-write-may-name-the-pages-it-rests-on.md))
- Date: 2026-12-27

## Context
A line about sources saves reading only if it is short, is there where agents look, and says "unchanged" as well as "changed". It also names pages, to people who were not there
when it was written.

## Decision
- `read_page` and `read_pages` say after the text, for the row and for each section shown: `based on: "Sales of January" (1a2b3c4d, unchanged)` or
  `(1a2b3c4d, changed 2026-12-27T05:44Z in §rent)`. At most three changed sections, twelve lines, changed ones first.
- `query_rows` names the rows whose sources changed (`row 5e6f7a8b basis changed: …`, ten of them, the rest by id) and says in one line which did not. Nothing for counts and sums.
- Rows and pages without a source are answered as before, to the byte, for one lookup by key.
- **Each reader hears only of sources they may open now** (`mayOpen`, the conditions of `findVisiblePage`): not private pages of others, pages limited to roles, pages hidden from AI (for a
  connection), pages out of its range, in the trash, or in a workspace they are not in. Nothing says that there is another source, how many, or when it changed. A connection of
  somebody who is a guest of a workspace hears of nothing there, as everywhere (docs/adr/1253-*); the person hears of the pages they were given.
- **What is missing tells nothing either.** Each reader is told of the newest ten sources of those they may open. Ten were kept in all before: ten hidden ones named later pushed the
  others out, so who saw a source go knew that at least so many had come. Now a hundred are kept for one row or section; past that the oldest go, counted only among those the writer
  may open.
- A page in `from` that is not there and one the writer may not open get the same answer.
- Titles are data: quoted, on one line, without control characters, at most 40 characters.
- For people: the change history of a row lists the pages above the changes, each a link, with "Changed since". `GET /pages/:id/basis`, members only. Public pages, exports,
  versions and webhooks say nothing.

## Alternatives considered
- **A mark in every line of `query_rows`**: 200 rows with one mark each cost more than the one line that says "all of them".
- **Say "one more source you cannot see"**: it tells that a page exists.

## Consequences
- If the only source of a row is hidden from a reader, the row looks like one without a source.
- The state of the sources is worked out at each read; nothing is sent to anybody when a source changes.
- A source everybody sees can still go when one writer has named a hundred newer ones, hidden or not. Nobody else can bring that about, or count by it.
