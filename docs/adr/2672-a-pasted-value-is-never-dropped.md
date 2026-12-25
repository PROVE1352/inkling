# 2672. A pasted value is stored or named, never dropped

- Status: Accepted
- Date: 2026-12-25

## Context
The start screen ([2671](2671-new-database-start-screen.md)) turns a pasted sheet into a database. The file import and
pasting into a table send rows to `rows/batch`, which leaves out a value that does not fit its property and says nothing.

## Decision
- **Rows go through `rows/many`** ([2643](2643-create-rows-all-or-none.md)): it refuses such a value and names the row. Up to
  2,000 rows a paste, 200 a request; more is said before anything is made, and the file import takes 50,000.
- **A type is guessed only when every value of the column survives it.** Leading zeros, a leading +, more than 15 digits,
  `2026.10` and mixed units stay text; a date with a time of day stays text. Values decide over the column's name, and the
  name decides when there are none.
- **A type picked by hand that a value does not fit stops the button** and names the first such value. So do a title over 300
  characters, a text over 10,000 and a 51st option.
- `x` means "no" in a column that also has `o`, and in the Korean app; otherwise it is a tick. A date without a year is the
  nearest one, and the preview shows the year.
- Whether the first line is column names is guessed and can be switched. Two columns of one name stay two.
- **When rows fail, the page goes too.** A request without an answer is sent again under its key, a 429 after the wait the
  server asks for. If it still fails, the new page is deleted for good and the pasted text is still in the box. Without a
  connection for that either, the message says what is left. The file import removes its new database the same way.

## Alternatives
- **`rows/batch`**: 1,000 rows a request and no limit per minute, but the lost cells are found out later or never.
- **Leave misfits empty and list them**: the list is gone with the screen, and the sheet may be too.

## Consequences
- One "n/a" in a column of numbers makes it text, or has to be removed first.
- 1,000 rows of two columns are in after 1.5 s (test server, 1.5 CPU).
- A tab closed while rows go in leaves what is there so far; the browser asks before it closes.
- The file import still marks a value that does not fit with ⚠ and leaves it out.
