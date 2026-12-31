# 2833. While someone works in a database, the text around it is out of reach

- Status: Accepted
- Date: 2026-12-25

## Context
[2831](2831-the-table-keeps-its-keys-clipboard-and-undo.md) kept the table's events from the editor. That is not enough: the
browser itself writes into the text. A press inside selected text moves neither the focus nor the selection, so the next key
replaced the whole page. ⌘Z in a field with nothing of its own to undo takes back the last typing anywhere in the document and
puts the caret there. When the focused element goes away (a deleted row, a moved card) the focus falls on the body or on the
editor.

## Decision
- One module (`lib/databasePlace.ts`) knows where the person works: in the text, or in a database (its block, what was opened
  from it, the row beside the page). It listens on the window.
- **Only what the person does moves that place**: a press, or a key that moves the focus. A cell that saves, rows drawn again
  and a list that gives the focus back do not. For a second after a press elsewhere, a focus coming back to the table is
  returned. A focus that arrives in the text without a press (a screen reader, find) is being in the text.
- Going into a database drops a selection of text outside it, the browser's and the editor's own, and puts the focus where the
  press was. This comes first, because text under composition (Korean, Japanese) cannot be cancelled.
- The text is changed only while it has the focus: input, cut and paste aimed at it from elsewhere are stopped, and nothing else.
- ⌘Z with the focus on nothing is the table's, after everyone else had their turn: a dialog, a canvas, the pen, a covered page.
  The place lasts as long as the table is on the page.
- Fields in a database, in the row beside the page, and the page's title and properties have an undo of their own. The
  browser's is never used there.
- In doubt nothing is held back.

## Alternatives
- *A check in each cell, button and dialog*: that is what there was; every new control is a new hole.
- *Being in the table until the person presses in the text, with every key for the text stopped until then* (the first version
  of this module): a field that saved after the press counted as work in the table, and the next words were lost.
- *The table in an iframe or a shadow tree*: separates undo and selection, but not drag, copy, theme and dialogs.
- *Block ⌘Z in empty fields only*: whether the browser has something left for this field cannot be asked.

## Consequences
- `scripts/database-keys/run.mjs` checks both directions in a browser: 22 keys in ten places, as an editor and as a reader,
  with nothing, part or all of the text selected, change nothing in the page's document; and from seven states of a table (a
  changed field, an open list, a slow save) one press on the text, the title, another table, a comment, the share window or a
  canvas is enough to write there, with Backspace and ⌘Z.
- A field's undo goes by runs of typing (one second), not by the browser's own steps.
