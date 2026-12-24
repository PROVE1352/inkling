# 2618. Sheet sync plans on the columns and rows as they are after the fetch

- Status: Accepted (changes the write step of ADR 0306)
- Date: 2026-12-24

## Context
A sheet sync read the database's columns, fetched the sheet (up to 20 s), and wrote the whole column list
back. A column added, renamed or changed in between was lost (A-M13).

## Decision
- The columns and rows are read after the fetch, inside the transaction that writes them. The `collections`
  row is locked `FOR UPDATE`, as `PUT /collection/fields` does (ADR 0809), and the sheet's changes are
  planned on what is locked.
- Lock order stays tree, collection, rows (ADR 0800). Only new rows need the tree lock, and whether there are
  any is known only from the plan. A run therefore starts without it, and one that finds new rows ends
  without having written anything and starts over with the tree lock.
- The transaction is retried on a deadlock like the column route.

## Alternatives considered
- **Merge the two column lists**: has to guess whether a missing column was deleted or never seen.
- **Always take the tree lock**: every sync, also one that changes nothing, would hold up page moves.
- **Refuse when the columns changed**: the sync would report an error for an ordinary edit.

## Consequences
- The plan (at most the import limits for rows and columns) is computed while the collection row is locked, and twice when there are new rows.
- A column deleted during the fetch but still in the sheet comes back as a new column, as on any later sync.

## References
- apps/server/src/routes/sheetSync.ts (`runSheetSync`), apps/server/src/routes/sheetSync.db.test.ts
