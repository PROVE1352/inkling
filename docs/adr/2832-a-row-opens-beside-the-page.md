# 2832. A row of a database inside a page opens beside it

- Status: Accepted
- Date: 2026-12-25

## Context
A row opened from a database in a page replaced that page. Writing three rows meant going back three times.

## Decision
- **A row opens in a panel at the right edge** made of the page screen's own parts: heading, properties, editor. It syncs like
  the row's page, with the row's own rights. "Open as page" goes there; Esc or a press beside it closes, and the focus is back
  on the cell or card.
- **New cards and lines open there too**, with the name ready to type: a board and a list have nowhere to type it.
- No comments, history or side panel in it: those belong to the page on the screen, and a comment would land there.
- A row opened inside the panel, and any row on a phone, goes to its page.
- The open row is kept in a small store and drawn by the page screen, not by the block: the block may be moved or redrawn by
  someone else while the row is open.
- The panel's code is fetched when the first row opens.

## Alternatives
- **In the address** (`?row=`): a link that opens it for others, but Back would then close panels instead of leaving pages. The
  row has a link of its own.
- **On the database page too**: it would change what a click there has always done; a later decision.

## Consequences
- A title typed less than half a second before leaving was dropped by the heading's delay. It is now saved on the way out, on
  every page.
