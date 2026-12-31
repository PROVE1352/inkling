# 3126. A change is told to those who may know of it

- Status: Accepted (goes on from [3010](3010-who-may-see-a-page-is-said-in-one-place.md) and [3015](3015-open-pages-follow-who-may-see-them.md))
- Date: 2026-12-27

## Context
A message without content still says that something happened. Somebody who hears "the list of pages changed" whenever a colleague works on a
private page knows when that colleague works on one.

## Decision
- **On a page's document** there are only people who see the page. Page guests hear of comments only: suggestions and section marks are for
  members (the notice of 2557 went to guests as well, now it does not).
- **The list of pages** is told to a member when a page changed that they see now, or saw before the change: a page put in the trash or taken
  to Private leaves their list. To know the "before", the watch keeps for each page of a workspace in use its section, its author and a digest
  of what the list shows. Shared pages are for every member, private ones for their author. For a page that is or was limited the database is
  asked whether its limits let the person pass, and, when it was moved or its limits changed (0.37.1), whether the place where it stood and the
  limits that stood on it did: who saw it there hears that it is gone, who never did hears nothing.
- **Guests** are not told of the list. What a guest sees depends on where in the tree a page is and was, and a mistake would show here. Their
  list is asked for every 20 s as before.
- **Notifications, threads, questions and Later** count under the conditions of the route that reads each list (`visibleNotifCond`,
  `readThreads`, `openQuestions`, `readLater`): the person is a member of the workspace, or a guest of the page or one above it where the route
  lets guests in; the workspace is not deleted, and not closed to them until they turn two-step verification on; the page is not in the trash,
  and its limits let them pass. "Sees the page" alone is not enough: a shared page is shared with the members, and somebody who left is none.
  In 0.36.2 they went on hearing of threads they had followed.
- **A row that goes counts only if the person could open its page.** What somebody kept of a page that was hidden from them since goes with the
  page, and they do not hear of it.
- When access itself changes, `{t:'access'}` (3015) says so.

## Consequences
- One digest per page in memory, about 250 bytes, for the workspaces of people who are online.
- When a limited page is deleted for good without having been in the trash, nobody can be asked any more who saw it: owners and admins are
  told, the others see it go within three minutes.

## References
- apps/server/src/liveChanges.ts (`tellLists`, `opensSql`), sight.ts; liveChanges.db.test.ts (private, limited, taken to Private, words in
  messages; what is told against what the lists show, for members, guests, people who left, closed and deleted workspaces)
