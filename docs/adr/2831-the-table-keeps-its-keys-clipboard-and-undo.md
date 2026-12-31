# 2831. A table inside a page keeps its keys, clipboard and undo

- Status: Accepted
- Date: 2026-12-25

## Context
The table has a keyboard grid of its own ([1407](1407-database-table-keyboard-grid.md)) and now sits inside ProseMirror, which
also wants the arrows, Enter, Delete, ⌘Z, copy and paste. Tiptap's node view keeps only events from form fields away from
the editor: a press on a cell selected the block, copy took the block, paste went into the page.

## Decision
- **Where the focus is decides.** The view's box carries `data-own-keys` (as the PDF preview, [2481](2481-pdf-preview-is-view-state-of-the-file-block.md)) and
  the node view's `stopEvent` keeps every event of it except drags. A file or a block can still be dropped around it.
- **In and out:** a press on a cell, or Enter on the selected block, goes in. Esc closes a field, and on a cell goes back to
  the page with the block selected. Tab leaves at either end. ⌘A in the table does nothing: it would select the page.
- **⌘Z in the table takes back the cells edited there, by this person, in this block** (100 steps, gone with the page). It
  never reaches the page's undo, and the page's undo never touches cells. A cell is put back only while it holds what was
  written; one that someone changed since is left, and a message says so. A paste and a cleared range are one step. New
  and deleted rows are not undone (the trash has them).
- Enter that ends a Korean syllable stays in the field, as in every cell.

## Alternatives
- **One undo for page and cells**: Yjs undo has no place for REST writes, and it would rewrite a shared database on a ⌘Z
  meant for a sentence.
- **No undo in the table**, as on the database page: in the middle of a text ⌘Z is a reflex, and the browser would have undone
  the page's typing behind the table.
- **`selectable: false` for the block**: no clashes over the mouse, but the block could not be selected, moved by keys or copied.

## Consequences
- Enter on a selected database no longer adds an empty line under it; the arrow keys go to the next line.
- If a node view of another block gets a grid, it needs only the attribute and `ownBlockEvents`.
