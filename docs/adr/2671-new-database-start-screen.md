# 2671. "New database" asks first and makes nothing until the button

- Status: Accepted
- Date: 2026-12-25

## Context
"New database" made an empty table with three fixed properties and opened it. People who came with a sheet, a list or only an
idea of the columns had to delete those and start over, and everyone who only looked left an empty "Untitled" behind.

## Decision
- One start screen for every way in: the sidebar's menu, ⌘P, a page's "Add sub-database", and a new slash menu item. It offers
  five uses with their properties and views, a box for column names or a pasted sheet, a file import, an empty table, and a
  request to copy for an AI. Below them is the table as it will be.
- **Nothing exists before a button is pressed.** Closing with Esc, ✕ or the browser's back leaves no page. A use's rows are
  examples for the preview and are never sent.
- **It is a dialog, not an address.** The document under it keeps its caret, so the slash menu can put the new database's
  view where it was called, and the place (parent page, section) travels in the request (`lib/newDatabase.ts`) instead of in
  a URL somebody could reload or share. It is a chunk of its own, loaded on first use.
- **The server calls no AI.** The panel builds a sentence to copy, and links to the connections screen when no agent has
  connected.
- Type names are those of the properties window. The place of a sixth use, a vote, is kept in the order; it appears when that
  property type exists.

## Alternatives
- **Make the page first and ask on it**: a closed tab leaves the empty database this was meant to end.
- **Built-in templates**: they carry pages, texts and starter rows. The uses are five short tables whose types the person
  changes before anything is stored.

## Consequences
- One more press for people who want the old default: "To-dos" is chosen when the screen opens, and Enter on the button makes
  it.
- The first column is the rows' title, which has no name of its own: a database shows "Title" where the sheet said "Name".
- Guests do not define properties ([2670](2670-first-properties-and-views-with-the-page.md)), so they do not get the item.
