# 2834. A cell saves what was changed in it, however it is left

- Status: Accepted
- Date: 2026-12-25

## Context
A cell being typed in was lost when it left the screen without a blur: scrolled away in a windowed table, its view switched or
its block moved by someone else, the back button, a reload. The other way round, a cell that was only opened wrote its old
text over a newer one, because it was compared with the value at the end instead of the one it opened with. And undo compared
with the screen, which may be 15 seconds old.

## Decision
- `useCellDraft` holds the text of a title or text cell. It saves when the field is left and when it is unmounted, and only if
  the text differs from what the field opened with. Closing the tab saves and asks.
- The row with the focus stays drawn when it is out of sight, so typing goes on while one scrolls.
- Undo and redo send what each cell must still hold (`was`) with `PATCH …/collection/rows/batch`. The server locks the rows,
  leaves a cell that holds something else, and answers with what it found. One request for all rows of a step, titles too.
  Relations and page guests, whose cells that route does not write, go row by row with `baseVersion`
  (`GET …/row?raw=1` now carries `version`, not for guests).
- A copy of the page draws a database's rows for the clipboard up to 1,000, not only those in sight.

- The server compares and answers only cells that are written in the same request and that every reader of the row sees as
  they are stored. A relation may name pages the caller cannot see, and a right guess would tell as much as an answer.

## Alternatives
- *Save on every key*: a request per letter, and every half word in the row's history.
- *Read the rows, compare, then write each one*: a cleared range of 60 rows took 14 seconds to come back, and what someone
  wrote in the meantime was lost.

## Consequences
- For a guest a title is still read, compared and then written: a rename in between can be lost (tens of ms).
