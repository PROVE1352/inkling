# 3147. Undo survives an editor that is put back on the page

## Context
⌘Z did nothing on a page that had been locked and unlocked while it was open, until the page was loaded again. BlockNote takes the editor off the
page and puts it back whenever `editable` changes. y-prosemirror's undo plugin destroys its `UndoManager` when its view goes, and its state
hands the same one to the next view: it keeps its steps but hears of no change any more. So it was with every way a page turns read-only and back.

## Decision
`capUndoHistory` (0701) runs at every mount of the editor, not only the first, and puts back what `new UndoManager` listens to on the document. Steps
from before the change of `editable` can still be undone.

## Alternatives considered
- **A patch of y-prosemirror that does not destroy it**: the manager would then live on where the editor is gone for good, until its document goes.
- **A new manager at each mount**: what was written before could no longer be undone, and the plugin's state would have to be replaced from outside.

## Consequences
- It uses `afterTransactionHandler` and `destroy` of Yjs' `UndoManager`, which are public but not documented. `undoCap.test.ts` fails when they change.
