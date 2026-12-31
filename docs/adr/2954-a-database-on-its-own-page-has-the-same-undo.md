# 2954. A database on its own page has the same undo, and ⌘A takes one table

- Status: Accepted
- Date: 2026-12-27

## Context

⌘Z worked for the cells of a database inside a page (2831) and did nothing on the database's own page, which
still had the older handlers. A row added or deleted could not be taken back in either. ⌘A chose the whole
page in a table of the text, the sidebar too on the page of a database, and nothing at all in a database
inside a page.

## Decision

- `CollectionView` uses `useRowEditing` like the block. Its handlers are gone; the menu of row templates stays its own.
- A step is cells, or one whole row. A row that was added goes to the trash and one that was deleted comes
  back. An added row whose title or cells are not as they were made stays, and a message says so. Its text
  cannot be compared from here: it goes to the trash with the row, and the message that says so has the way back.
- Guests may delete nothing, so an added row is no step for them.
- Clearing cells of several rows is one request and one step. Relations and guests still go row by row (2834).
- On the database's page the key is the table's when the focus is in the view or on nothing. A field keeps its own
  undo once something was typed in it. A cell's field that was only opened gives the key on: a new row opens its name
  by itself, and ⌘Z right then is about the row. The same holds inside a page.
- ⌘A in a cell chooses every cell of the table. In an open field it is the field's text first, then the table.
- ⌘A in a table of the text chooses the text of the cell (since 0.35), then that table; pressed again, the page. The selection is made through ProseMirror's
  own registry of selections, so prosemirror-tables is still no dependency of the app.

## Consequences

- Steps last as long as the view is open: leaving the page forgets them.
- Rows that a paste added stay when the paste is undone, as before (2831).
- The order of cards on a board and changes to properties or views are not steps.
