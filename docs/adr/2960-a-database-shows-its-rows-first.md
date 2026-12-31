# 2960. A database shows its rows first; everything else is one line and one kind of window

- Status: Accepted
- Date: 2026-12-25

## Context
On a phone the first row of a database started 295 px down, under a cover area, a large title, view tabs that were cut off and
small grey words for tools. The table drew a line on all four sides of every cell, cards had borders inside bordered columns,
and each window (properties, filter, automations, templates, import) had its own boxes and buttons.

## Decision
- The page heading is one line and the toolbar is one line. Tabs are for panes of 42rem and more; under that one button names
  the open view and lists all of them. The switch is by container width, so a narrow side pane gets it too.
  "New row" is the bar's one accent and keeps its name on a phone, where a bare "+" could also be a new view.
- A table has a filled header and one faint line between rows. Hovered row, chosen cell and header are three different faces.
  A row is one line: 36 px, 44 px on touch. Long text and many tags are cut; the whole value is in the cell's own list and on
  the row page. Numbers end at the right.
- A card is a face without a border. Under the title come the labels, then people and dates, then the values that say nothing
  without their name ("Budget 9900"). Empty values take no room.
- Tools that every row has (open, menu) lie over the end of the title and show on hover and focus. On touch one arrow opens
  the row.
- Windows are built from the shared parts ([2940](2940-lists-and-forms-stand-on-surfaces.md)) and `panel.tsx`. In
  "Properties" a property is one line (name, type) and what is rarely done to it (options, order, delete) is under the arrow.
- On a phone a calendar day has dots; the rows of the chosen day are listed under the month, with one "New row".
- `collection.css` is loaded by `NewDatabaseHost`, with the app's shell. Tests load the views without a bundler.

## Alternatives
- *Rows that grow with their text*: a list of 10,000 rows is drawn as a window over fixed heights
  ([0302](0302-own-list-virtualization.md)); measuring every row costs the speed that makes such a table usable.
- *A row's height as a setting of the view*: worth adding when someone asks; one height is enough to start with.
- *Tabs that scroll sideways on a phone*: what was there. The last tabs were never seen.

## Consequences
- The properties on a **row page** keep every height: ink is stored by its distance from the top of the text.
  `scripts/row-page-head/run.mjs` measures it in a browser against written numbers.
- A new view is made at once with the name of its kind and renamed afterwards; the form that asked for both is gone.
