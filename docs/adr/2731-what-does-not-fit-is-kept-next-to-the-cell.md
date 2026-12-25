# 2731. A value that does not fit is kept next to the cell

- Status: Accepted
- Date: 2026-12-25

## Context
"TBD" in a column that becomes a number has no place in it ([2730](2730-values-go-with-a-changed-type.md)). Left in the cell, it is
drawn differently by every reader: the web table shows it, a board does not, a checkbox draws a tick.

## Decision
- The cell is empty, and the row keeps the old value under `was:<field id>` as `{ t: type, v: value, s: text the cell shows now }`.
  Kept when the value did not fit, when the new cell says less (`20,000원` → 20000), and for people and links, which a name
  does not identify. Options are kept by name.
- **When the type changes again and the cell still shows `s`, the kept value is read instead of the cell**, so changing back undoes the
  change. A cell written since then wins, and writing it drops the kept value (`PATCH …/props`, `…/rows/batch`).
- `was:` keys never leave the server (`toRowDTO`, templates made from a page) and cannot be written by a client.

## Alternatives
- **Leave it in the cell** (as before): see the context.
- **Delete it after a warning**: a person who presses the wrong type loses a column.
- **A table of undone values**: a migration and a clean-up job for what one key does.

## Consequences
- The version history of a page does not cover rows' cells; changing the type back is the undo.
- An option that is renamed between the two changes keeps its new name (the cell no longer shows `s`).
- Kept values count towards the size of the row and stay until the cell is written or the type goes back.
