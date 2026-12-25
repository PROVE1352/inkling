# 2651. Threads are answered where they are listed

- Status: Accepted
- Date: 2026-12-25
- Amends: 1412 (the Threads view)

## Context
A click in the Threads view left for the page. Reading five threads meant five pages, and the way back each time.

## Decision
- A row opens in place: all comments, the reply box, Resolve or Reopen, and Edit and Delete of the comments one may change. "Show in
  page" goes to the page, now also to the paragraph (`?thread=` used to open only the panel).
- The reply box is the panel's own (`ReplyBox`): the same mentions, ⌘/Ctrl+Enter, and now arrow keys, Enter and Tab in the @ list.
- Whether there is a box comes from `GET /pages/:id/lock` (`canComment`), asked when the row opens. The server checks again on send.
- **An opened thread stays**: reading it takes it out of the list of new replies, so the view keeps the ones opened during this visit,
  at the place they had (`threadRows`). What the server says about them comes from the `all=1` list, asked only while there are any.
- **A text leaves the box only when it was sent.** Before, it was cleared on send and a refused comment was lost. Now the box keeps it with
  the reason. An unsent reply or new comment is also kept in `sessionStorage` per person and thread (at most 30), so closing
  the box, another screen or a reload does not lose it, and a reply begun in one place goes on in the other. Cancel, a sent
  comment and logging out remove it.

## Consequences
- Opening a row costs two requests (the page's comments and its lock). The comments of the whole page are fetched for one thread; the
  answer is the one the page panel uses and is shared with it in the cache.
- Esc closes a row and returns the focus to it.

## Alternatives considered
- **A route for one thread**: less data on pages with many threads, a second cache of the same comments to keep in step.
- **Removing a row once it is read**: it disappeared under the hand that was about to answer.
- **`localStorage` for drafts**: outlives the tab on a shared computer.
