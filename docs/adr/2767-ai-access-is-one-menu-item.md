# 2767. AI access is one menu item, and nothing opens without a question

- Status: Accepted
- Date: 2026-12-25

## Context
The levels of 2760 need a place in the app, and people move pages and lines by hand every day. A page dragged out of a
hidden section would either open to AI unnoticed or stay hidden unnoticed. Dividers (2598) could only be drawn from a
submenu.

## Decision
- One item, **AI access**, in the page's menu (2690) and one for the divider. The dialog lists the five levels in plain
  words with what each means. Choosing changes nothing until **Apply** (or Enter): a level that the arrow keys only pass must
  not open a page for a moment, because what an AI read cannot be taken back. When the choice allows more, a line in the
  dialog says how many pages would open to AI; the server works that out from the stored limits, without writing or locking. A choice
  shown as only taking away is sent with `narrowOnly`, and refused if it would open something by then; one that opens carries the stamp of what was shown. It says where an inherited level is set, who may allow more, and
  what the setting cannot do.
- The sidebar shows a small sign only where a page has a level of its own; the pages of a section are covered by the sign on
  its line. No sign means the default.
- A move never opens a page (2762). When the new place allows more, a question follows the move and names the pages that would open.
  "Keep the limit" has the accent, the first focus, Enter and Esc; the button that opens is a plain one. The same goes for
  the question after a line was moved or removed, and for "Deny" where an agent asked for more.
- A **+** between two rows draws a line and opens its name. The line itself is dragged, and it has a menu. Removing it can
  be undone. Phones use the menus.
- Pasting two or more `KEY=value` lines or a known kind of key, or attaching a `.env` file, asks once per page whether to
  hide the page from AI. Nothing is hidden without an answer. The check runs in the browser and passes on yes or no only.
- A level wider than the place allows is named as an exception, before it is applied and afterwards (2768).
- A level the caller may not set is off from the start, with one line that says what holds it and whom to ask (2768): somebody else's
  limit, the caller's own limit above, or somebody else's on a private page. An admin who opens a level that only somebody else set
  can apply it as it is, and it stays when that person lifts theirs. The question after a move is asked only of who may say yes.
- What was made from a template of a hidden page says so in a short note with a button that opens it (2761).
- What agents asked for (2763) shows as one line above the page tree until someone answers.

## Alternatives
- **Ask before the move.** A dialog in the middle of a drag, also when nothing changes. The move is safe as it is, so the
  question can wait.
- **Hide such pages automatically.** An agent that suddenly cannot find a page is hard to explain, and `.env` text is often
  an example.

## Consequences
- Someone who closes the question keeps pages hidden in an open place; the sign on the row says so.
- Undoing the removal of a line whose form was a template brings it back as read only: the form was a copy that is gone.

## References
- apps/web/src/components/AiAccessModal.tsx, apps/web/src/lib/aiAsk.ts, apps/web/src/lib/secretText.ts
- 2598, 2690, 2760, 2762, 2763
