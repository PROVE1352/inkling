# 2730. A property's values go with it when its type changes

- Status: Accepted
- Date: 2026-12-25

## Context
Changing a type changed the definition only. Text under a new select showed nothing (no options), a select under text
showed option ids (`aaaa0001`), a person or a relation showed uuids, and any text under a checkbox drew a tick in the web
table. The values were still stored, so nothing was lost, but it looked lost.

## Decision
- **The server converts the cells in the transaction of `PUT …/collection/fields`** (`fieldConvert.ts`), so the web app, an
  older tab, the API and `update_fields` get one result. Same permission as the property list. No migration.
- **A cell is read as the text it shows and written as the new type reads that text**, with the rules of the new-database
  screen ([2672](2672-a-pasted-value-is-never-dropped.md)), now in `packages/shared/cellValues.ts`. Links, addresses and phone numbers
  take any text, as their cells do.
- **Text to select makes the options**: one per different value, spelled as it is, in row order, after options the caller sent.
  Over 50, the most used get one. Multi-select splits at `,` and `;`, not inside `1,200`.
- **What does not fit is counted and named before saving.** `POST …/collection/fields/check` runs the same plan without
  writing: cells with a value, how many do not fit, three examples, the options it would make, and rows that hold an option
  being removed. The properties dialog shows it under the property with "Keep it as Text"; the button says "Save with empty
  cells". The PUT answers with the same as `changes`, and `update_fields` prints it.
- **Counts, examples and options come from rows the caller sees.** Rows in the trash and hidden rows are converted without a word.
  The title of a linked page that is private to the caller is not written into a database others see.
- **No change-feed entry, webhook, notification or edit time per row**: the collection's version changes once, and open tabs fetch once.
  Row versions (`baseVersion`) do change, since the cells did.

## Alternatives
- **Convert when a cell is drawn**: every reader (web, export, filter, chart, formula, MCP) would need the old type and its options.
- **Convert in the browser with batch edits**: other clients differ, a closed tab leaves half, and 10,000 rows are 10,000 feed entries.
- **Refuse a change with misfits unless told**: breaks older tabs and scripts, for a change that can be undone ([2731](2731-what-does-not-fit-is-kept-next-to-the-cell.md)).

## Consequences
- 10,000 rows take about 0.5 s ([PERFORMANCE](../PERFORMANCE.md)); edits of those rows wait that long, reads take no lock.
- A row under an edit lock of its own is converted too: the property list was never bound to row locks.
- View filters, form questions and automations that name an old value or option are not rewritten.
- A person put into a cell by a type change gets no assignment notice.
