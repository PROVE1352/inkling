# 2830. Databases inside a page are edited in place

- Status: Accepted
- Date: 2026-12-25

## Context
A database view in a page ([2120](2120-inline-database-view-is-a-page-embed-with-a-view.md)) only showed its rows. Ticking
one box meant leaving the page. It was read-only because the write handlers lived in `CollectionView`, which was
changing at the time, not for a reason of rights or storage.

## Decision
- **Table (and a form's rows): cells, titles, new rows, delete, paste. Board: new cards, and a card dragged to another
  column. List: new rows.** Calendar, gallery, timeline and chart still only show; votes are cast in all of them, as before. The block stores what it stored before: a database id and a view id.
- **The database decides who edits, not the page around it.** Someone who may write the page but not the database sees
  rows only. Someone who may edit the database does so on a page locked for them. The server checks every write as on the
  database page; the block only leaves out what would be refused. Guests get what they get there: cells and new rows, not
  options, paste, people or delete ([2146](2146-guests-open-shared-collections.md)).
- **The view's settings are not changed from a page** (`CollectionSetupLockedContext`, as for guests): sort, properties, stored widths, card order. Others see the same
  view on the database page. A width dragged in the block lasts for that screen.
- **A new row takes the values its view filters by** ("is" or "contains", every condition), so a row added under "tasks
  of this project" belongs to the project and does not vanish.
- **Who may edit is asked late.** The page list already knows locks; a level given to one member is asked for when the
  pointer or the focus first comes to the block, row templates when the first row is added. A page of databases opens with
  the requests it had.
- **Above 40 rows a table or a list in a page draws only the rows in sight**, one line each, as the database page does above
  150. Cells that can be edited cost about a third more to draw; the block shows a dozen rows at a time.
- Editing is on only where the page editor says so (`LiveDatabasesContext`): not in pen mode, a row template's body, a
  recovery preview, a presentation (copies of the DOM), a public page or an export.
- The write handlers are in `collection/useRowEditing.tsx` and use the routes the database page uses. `CollectionView` keeps
  its own for now.

## Alternatives
- **Editing follows the page's rights**: a locked meeting page would stop its owner's team from ticking the tasks in it, and
  the same row would be open one click away.
- **Rows in the page's Yjs document**: live for everyone, but a second home for the same cells, and every reader of the page
  would receive rows they may not see.
- **Read-only cells until the pointer arrives**: cheaper to draw, but a tap on a phone would hit a cell that is just being
  replaced. Drawing fewer rows gained more (PERFORMANCE.md).

## Consequences
- Someone else's change shows within 15 s (at once on returning to the window), as on the database page. A draft in an open
  cell is kept. Two people on one cell: the later one stays.
- In a table of 41 to 150 rows, long tags are cut to one line in the page and wrap on the database page.
- The browser's own search finds only the rows in sight; printing draws them all.
- A row that carries its own lock looks editable; the server refuses, the value goes back and a message says why.
