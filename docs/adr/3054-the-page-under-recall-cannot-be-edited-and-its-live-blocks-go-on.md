# 3054. The page under recall cannot be edited, and its live blocks go on

- Status: Accepted
- Date: 2026-12-25

## Context
The live page stays mounted under the copy (ADR 3050). Two things follow. Keys can still reach it: Chrome undoes the last
typing of the frame whatever has the focus, so one ⌘Z while recalling took a letter out of the page; the pen's undo listens
on the window, and the palette offers commands that work on the text. And a plain clone is out of date at once where a block
loads or changes by itself: a chart below the screen had not been drawn yet, a vote did not arrive, a long table showed
blank rows.

## Decision
**Nothing typed reaches the page under it** (`guardUnder`, `holdCommands`, unit-tested):
- the focus is taken out of it on opening;
- keys, pastes, cuts, drops and input aimed at it stop at the window, before any other listener. So do Backspace, Delete and
  undo, redo, cut and paste keys pressed while the focus is in the mode or nowhere. The sidebar and dialogs keep their keys;
- commands of the page, its text, the pen and tables are not available, from keys or the palette;
- the pen's toolbar, which stands on the window, is out of sight until the mode ends;
- it is `user-modify: read-only` for the browser, whose own Undo asks nobody. This is one style rule on the pane; the
  editor's DOM is not touched.

Others no longer see the person's caret in the text while they recall; they still see that the person is on the page.

**Live blocks are copied again** when the original changes (charts, database views, pages shown inside, queries, link cards),
at most every 150 ms for a block. Blocks load when they come on screen, so when a copy that waits comes near the screen, the
page under it is scrolled to the original, one after the other; its own place is given back at the end. A long table inside
follows the scrolling of its copy. What has not arrived is not an empty place: the block shows its title, or its name.
Buttons that would do nothing in the copy ("Edit chart", "Open database") are left out.

Ids inside copied drawings are renamed with what refers to them: a clip or a gradient taken from the hidden drawing is hidden
too and would draw nothing.

## Alternatives
- *Unmount the editor*: the place, the connection and the undo history go with it.
- *Set the editor to read-only*: BlockNote draws every custom block anew, and the pen and the tables are not covered.
- *Render the live blocks a second time in the copy*: they would be pressable, and each would need the editor's providers.

## Consequences
- A new block that loads its data late has to mark the waiting part with `data-print-pending` or `aria-busy`, as for print
  (ADR 2783), to be named here instead of shown half done.
