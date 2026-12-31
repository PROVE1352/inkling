# 3122. An agent's write says when table rows are gone

- Status: Accepted
- Date: 2026-12-27

## Context
An agent wrote a table back and 18 of its rows were not in it. It noticed 17 seconds later by chance. That cause (line breaks in cells) is
fixed (ADR 2956), but a model can also just leave rows out, and the answer to the write said "Done" either way.

## Decision
`update_page`, `patch_section` and `patch_sections` answer with one more line when rows went:
`table rows: 99 -> 81 (on the whole page). If you did not mean to remove them, write them back or use restore_version.` With a table gone:
`tables: 12 -> 11, table rows: 99 -> 91 …`. Nothing is refused.

- Counted in the document right before and right after the edit, in the same transaction. What others type meanwhile is not in it.
- Said from three rows on, or when fewer went together with their whole table. One or two rows are an ordinary edit.
- Over the whole page: rows moved to another table are not lost, and more or as many rows as before say nothing.
- Only of the page that was written, which the connection may read. Databases on it are not counted: their rows are pages.

The routes answer the same as `tableLoss: { tables: [12, 12], rows: [99, 81] }`. No tool description changed.

## Alternatives considered
- **Refuse such a write until it is confirmed**: long tables are shortened on purpose every day.
- **Always say the number of rows**: a line in every answer that nobody reads by the third time.
- **Per table**: finds a loss that is made up for elsewhere on the page, but a table that is split, joined or rewritten has no
  counterpart, and each guess would be a false alarm.

## Consequences
- A write that loses rows in one table and adds as many in another says nothing.
- A suggestion that a person or a rule accepts later says nothing to the agent.
