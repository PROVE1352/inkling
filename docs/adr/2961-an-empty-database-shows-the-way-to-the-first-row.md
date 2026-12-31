# 2961. An empty database shows the ways to the first row

- Status: Accepted
- Date: 2026-12-25

## Context
The start screen ([2671](2671-new-database-start-screen.md)) helps before a database exists. Whoever closed it, or opened a
database made by someone else or by an AI, saw "No rows" and a small "New row" line. Setting up columns by hand is the part
people get stuck on.

## Decision
- Where the rows will be, a database without a row shows: write a row, set up columns, import a file, and a box to paste into.
  Someone who may add rows but not change columns (a page guest, a locked setup) gets the first one only; a reader sees "No rows".
- Pasted text is read by the start screen's reader (tabs, CSV, a list, only column names) and handed to the import dialog as
  a sheet. So there is one screen that shows how text will be read, and it makes the missing columns.
- For an empty database the import dialog is set to add to it; otherwise it still makes a new one. Column names without values
  get their type from the name ("Due", "Amount"), as on the start screen.
- It is about rows that do not exist. A filter that hides every row still says that no row matches.

## Alternatives
- *Create the columns directly on paste*: faster by one press, but a wrong guess is then in the shared database, and there is
  no undo for columns.
- *Open the start screen again*: it makes a new database; this one already has a place, a name and people.

## Consequences
- Cells go to the dialog quoted and unescaped, unlike an export ("+82 10" stays as it is).
