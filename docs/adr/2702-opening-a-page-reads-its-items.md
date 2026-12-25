# 2702. Opening a page reads what the bell has about it

- Status: Accepted
- Date: 2026-12-25
- Relates to: 2653 (a thread that was on the screen is read)

## Context
The badge went down only when an item was pressed in the bell. Someone who opened the page any other way kept "you were mentioned".

## Decision
- Opening a page reads its mentions, assignments, due reminders, changes and AI summaries: `POST /pages/:id/notifications/read`. Comments,
  replies and mentions in comments stay unread until their thread was on the screen (2653), approval requests until they are pressed.
- A page in a hidden tab is opened when the tab comes to the front. Coming back to a tab counts as opening.
- The request is sent only when the list the bell already has shows something unread about the page, once per opening.
- What arrives while the page stays open keeps its badge until the person comes back or presses it.

## Consequences
- Opening a page with nothing unread costs no request.
- The bell lists 50 items. Something unread behind them is not noticed on opening; when a listed item is, all items of the page are read.

## Alternatives considered
- **`{ pageId }` in `POST /notifications/read`**: an older server ignores the field and marks everything read.
- **Reading what arrives on an open page at once**: a page left open in front would swallow every mention, its mail and its push included.
