# 2822. The row history shows what the reader sees now

- Status: Accepted
- Date: 2026-12-25

## Context
Old values outlive the state they were written in: a private database becomes shared, a row is hidden from AI, a member leaves, a property is removed because
of what was in it. A history is the easiest place to bring such a thing back.

## Decision
Every read goes through `readableLines` (`rowHistory/entries.ts`):

| What | Who gets it |
|---|---|
| Rows the reader cannot see now (private, out of a token's range, hidden from AI) | nobody: not listed, not counted, not mentioned by an undo, and an undo of them does not show on the call |
| Lines written while the page was private | its owner, also after it was shared |
| A row that moved to another database | the lines of the database it is in now |
| Links to rows out of sight | left out on both sides. A change made of such links alone is not listed, and they do not make a cell "changed since" |
| Who made a change | the account's name, also after the person left the workspace, as in versions and activity. Nobody once the account is deleted. A connection limited to a page tree: only people it meets there (2766) |
| People in a cell | members, by name, as in the database. Others are "no longer there"; for a limited connection those it does not meet too |
| A removed property | the web app says how many changed cells it had, without name or value; a connection hears nothing, also when it undoes a call (2905) |
| Changes not stored yet | "still being stored" only when a row the reader sees is among them, or with more than 500 waiting in the workspace |
| A property of another type now | its old text, number or date; ids of options, people and rows are "no longer there" |
| Votes | nothing. They are not in `props`, `rowCells` leaves counted and computed properties out, and no undo changes one (2900) |

- **Guests and public links have no history**: 403, as with versions. A guest sees the cells of today (2146); who changed what, and what stood there before the page was shared with them, is not
  theirs. A guest's own edits are in the members' history.
- A connection's answer is wrapped as untrusted content and counts as reading the page (0976, 2040).

## Alternatives considered
- **What the reader could see then**: a row hidden from AI today would still be told by its history.
- **Deleting lines when a page is shared or hidden**: the owner loses the way back, at a moment when nobody expects it.
- **A guest's own changes only**: useful, and needs its own rules for the old values, which others wrote. Left for later.

## Consequences
- `aiAccessLeaks.db.test.ts` calls the route and `list_versions` with the hidden fixture; `rowHistory.db.test.ts` has a test for each line above.

## References
- apps/server/src/rowHistory/entries.ts, read.ts
- 2146, 2760, 2761, 2766, 2900, 2905
