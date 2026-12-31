# 2957: Undo finds the page's text without the focus

Status: accepted (0.35.2)

**Problem.** After a block was deleted from its menu the focus is on the document, not in the editor, and Ctrl+Z reached nobody: the
block seemed gone for good. With the focus on a button (the formatting toolbar) Chrome runs its own undo on the last text it typed
in. It does not know what the editor did since, and brought a table back that had been pasted and undone before.

**Decision.** Every page editor registers its undo by its element. Ctrl+Z / ⌘Z and redo with the focus on nothing go to the text the
person was in last, else to the page's, after everyone else had the key (a database, a canvas, the pen, a dialog). The browser's
`historyUndo` and `historyRedo` in an editor are stopped and become the editor's own. The editor takes the focus back, so what is
typed next goes there too. A text that cannot be written and a page under a dialog are left alone.

A key is read by its place when the keyboard gives a letter that is not Latin ("ㅋ" for Z), for tables and canvases as well.
