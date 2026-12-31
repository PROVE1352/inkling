# 3155. The list of pages comes as what changed

- Status: Accepted (goes on from [3118](3118-an-open-database-asks-for-what-changed.md) and [3125](3125-an-open-screen-is-told-that-something-changed.md))
- Date: 2026-12-27

## Context
An open screen asks for the list of pages when it is told that the list changed. An edit of a page's text changes the time of its last edit, and that is in
the list: while somebody writes, every open screen read the whole list every 20 s. For 3,700 pages that is 1.3 MB (118 KB gzip) each time, for one
changed time. The time is needed: the page panel, folders, Home, search and pickers show it or sort by it.

## Decision
`GET /workspaces/:id/pages?since=<rev>`, as for the rows of a database (3118):
- **The server makes the person's whole list as before** and then leaves out what they have. It compares a digest of each finished page. Who may
  see what stays in one place, and a page they no longer see is among the ids that left, whatever the reason: a limit, a role, a move, the trash.
- **`rev` is a digest of the list this person sees**, so an answer counted from another list than the one the tab has cannot be put into it. If the
  server does not know `rev` (a restart, too long ago, another role) or more than half changed, the whole list comes. If the parts do not fit, the
  tab asks for the whole one.
- **Nothing depends on a notice having arrived, or on the order of two.** The changes are counted from what the tab has, not from a time.
- **The tab puts the changes into the server's last answer**, not into what is on the screen, which may be ahead (a page just dragged, one made
  without a connection).
- Digests are kept apart from those of databases, 48 bytes a page, 16 MB for all.
- When a tab is told stays as it was (3125): a new, renamed, moved, hidden page as it happens, the time of an edit every 20 s at most.

## Alternatives considered
- **The page's id and time in the notice**: nearly free, but a second place that decides who may know of which page, and one lost notice leaves a
  wrong time until the next whole list. A notice names nothing today (3126), and that is easy to check.
- **Only the times in an answer of their own**: a new route with rules of its own, 60 bytes a page for all pages each time, and new, renamed and
  moved pages still bring the whole list.
- **Pages by `updated_at` or a number of the change**: a limit, a role, a move or a pin changes a person's list without touching that, and a page
  that is hidden now would have to be remembered to be taken away.

## Consequences
- The database is read as before for each question; the bytes are saved, and the browser's time to read them.
- A page dragged to another place sends all ids once (37 bytes a page).
- Without `since` the answer is the one of before: tabs left open over an update, tools and scripts go on.
- After a restart of the server each tab gets the whole list once.
- A new web app on an older server (after going back a version) gets whole lists and no 304, until it is reloaded.

## References
- packages/shared/src/collectionDelta.ts (`applyListDelta`), apps/server/src/collectionDelta.ts (`pagesSince`), routes/pages.ts,
  apps/web/src/lib/pageListPoll.ts, api.ts (`usePages`); pageListDelta.db.test.ts, pageListPoll.test.ts, scripts/page-list-bench.ts
