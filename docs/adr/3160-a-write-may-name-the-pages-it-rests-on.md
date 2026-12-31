# 3160. A write may name the pages it rests on

- Status: Accepted (kept only if the measurement in Consequences holds)
- Date: 2026-12-27

## Context
In our runs an agent that took over a task read all seven sources again, 18 times out of 18, although the one before it had written that it had compared them.
Nothing said which state of a page a value was compared with. A value whose source a person corrected later looked like every other.

## Decision
- `update_row`, `create_rows`, `patch_section` and `patch_sections` take `from`: up to ten pages, by id, or one section of a page (`1a2b3c4d§prices`). In
  `create_rows` a row may have its own list (`$from`), and one call names 200 different pages at most. The server keeps one line per source with a hash of
  what it says at that moment (`write_basis`).
- In a page the line belongs to every section the write put text into, by its heading block: the new sections of an `insert_after`, not the one it was put behind;
  each subheading of an `append` or a `replace`.
- A source is compared by what it says, not by a date. Of a page: its sections in any order, its properties, and the cells of a row; a choice counts with its name, so "Approved" that is
  called "Rejected" now has changed. Not its title, place, order, comments, handwriting or who read it, not the name of a property, and not links between rows: a link is written on
  both sides, so linking a row to its source would change the source.
  Text that is changed and changed back is unchanged.
- A named section is found by its heading block, so it may move or stand under a renamed heading. It has changed when its own heading or text did.
- Sources add up: a later write with other sources leaves the earlier ones, and readers are told of the newest ten ([3162](3162-readers-are-told-what-changed-and-what-they-may-open.md)). A whole section replaced with `from` has only the new ones; `from: []`
  forgets. Undoing a call takes its lines along, and those of later calls that changed no cell of the row. So does deleting either page for good.
- A line has the id of its call, the same as in the history of the row (also over REST). When two calls name the same source of a row, both lines are kept: the newest is told, and
  the one before it is back when the newest call is undone. Not further back than one.
- A section that was edited since by somebody who named nothing is marked `edited since`: the text may no longer be what was compared. Adding to it leaves the mark; only a
  section replaced as a whole is without it.
- Naming costs what reading does: each page is read once in a call, pages of 64 KB and more count in the limit of reads by their size, and small ones together when they are
  more than ten (docs/adr/3060-*).
- A source that is deleted for good while the row is written is left out; the row is written.
- Writes to one page keep their sources one after the other (the row of the page is locked). Eight agents that added to one section at once went over each other's lines in
  different orders: PostgreSQL ended 18 of 80 as deadlocks, and their sources were gone without a word. The text of a section is stored before its sources; when these cannot
  be kept, the writer is told in one line.
- It gives no right and takes none. Documents and rows can be sources; a database, a canvas or a folder cannot: the rows that were read can be named.

## Alternatives considered
- **The date of the last change of a page**: it moves with a comment, a new place, a sorted list, and says nothing about the section that was read.
- **The change log instead of a hash**: it is kept for 90 days, and after that "nothing in the log" would read as "unchanged".
- **A source for every cell**: more exact, and a list of sources for each property in every answer. Rows are small; one list for the row is enough to know what to read.
- **Record what was read by itself**: agents read much that a value does not rest on, and every row would hang on all of it.

## Consequences
- Migration 0079 adds a table. An older server does not know it and works on; its writes leave the lines as they are. To take it back: `DROP TABLE write_basis`.
- A value in a row that a person changes by hand keeps the sources of the row. The history of the row says who changed it.
- A change kept as a suggestion does not keep `from`; the answer says so.
- A wrong value that was copied from an unchanged source stands as "unchanged": the mark says that the source is the same, not that the value is right.
- Whether agents read less with it is not measured yet. The limit was set before it was built: at most four of seven sources read, wrong and changed values found as
  before. If it does not hold, the feature goes.

## Limits
- `page§sales` is that heading and the text right under it. A change under its subheading `### January` leaves it unchanged.
- Undoing one cell of a call, or bringing back an undone call, does not touch the sources. A row brought back that way has none until it is written again.
- Writers that add to one section at the same moment leave it marked `edited since`, though each of them named its sources: the lines come in another order than the text.
- What is worked out does not count: rollups, formulas, votes, the names of people. A row whose sum changed because another row did is "unchanged".
- The lines are not counted in the storage of a workspace. Those of a section that was deleted stay, unseen, until the page is deleted for good.
