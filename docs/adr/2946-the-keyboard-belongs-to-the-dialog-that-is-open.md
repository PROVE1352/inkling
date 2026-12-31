# 2946. The keyboard belongs to the dialog that is open

- Status: Accepted
- Date: 2026-12-25

## Context
`Modal` left the focus on the button that opened it. Tab walked through the page behind, a screen reader said nothing,
and Delete, ⌘Z, a paste or typed letters went to what was behind: the table listens on the document for as long as cells
are chosen, the canvas and the app's shortcuts on the window. The browser's own undo is one list for all fields, so ⌘Z in
an empty field of a dialog took back the last typing in the page title. Dialogs with autoFocus lost the focus on closing.

## Decision
- `lib/dialogFocus.ts` is used by `Modal`, `ConfirmDialog` and the dialogs with a box of their own (fields, import, row
  template, large graph, new database). On opening the focus goes to the first text field in sight, else to the box, whose title is read.
- Without a fine pointer it goes to the box and never to a text field, autoFocus or not: the on-screen keyboard would
  cover the dialog. For the same reason closing does not go back into a text.
- Tab goes round, each step made by `lib/tabStops.ts`, in popups as well: Safari's own Tab passes over buttons, so it
  left the dialog from the last text field. Only the parts of a date field are left to the browser. Escape closes the last layer opened (`lib/layers.ts`), also while the exit of another one is shown.
- Closing goes back to where the focus was: from a menu item, to the button of that menu; if the button is gone, to the
  next control in its row, list or section.
- Keys, clipboard and undo stay in: events of the dialog stop at its edge, and `lib/keyGuard.ts` drops what is aimed at
  the page while nothing in the dialog has the focus. What is drawn over the dialog later (menus, a question, the editor's
  own popups) keeps its keys. The row beside a table uses the guard alone.
- The search and the commands (`lib/useDismiss.ts`) have keys of their own and take only the guard and the way back
  (`useWayBack`), unless another page was chosen in them.
- Going back gives a text its caret. A table cell that was being typed in has saved and closed its field when the focus
  left; it is opened again with the caret where it was. A cell that was only chosen is chosen again.
- After a row's menu or "delete this row?" closes with nothing done, the row's cell has the focus, and Delete or
  Backspace there empties nothing until the next step or press in the table.

## Alternatives
- *`<dialog>` with `showModal()`*: the menus, toasts and questions drawn on the body would be inert under it.
- *`inert` on the app while a dialog is open*: does not stop listeners on the document or window, and the undo toast
  could not be pressed.
- *Every listener asks whether a dialog is open*: the next one forgets.

## Consequences
- In Safari Tab reaches the buttons of a dialog whatever the setting of the system.
- A listener on `window` or `document` in the bubble phase hears nothing from a dialog. Code in a dialog listens there.
- App shortcuts (⌘K, ⌘P) do nothing over a dialog, and do not fall through to the browser.
- The image and PDF viewers, the presentation and the intro take every key themselves and stay as they are.
