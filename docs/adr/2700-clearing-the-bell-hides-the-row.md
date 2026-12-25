# 2700. Clearing a bell item hides its row

- Status: Accepted
- Date: 2026-12-25
- Amends: 1000 (notifications), 1003 (the agent inbox)

## Context
Nothing could be taken out of the bell: it could only be marked read, and read items stay for 90 days. The rows are used by more than
the bell. The due-date scan and the backup alert look for a row of today before they write one, the hourly caps count rows, an agent's
inbox lists what it has not acknowledged, and a Later item shows the kind and the words of the notification it was saved from.

## Decision
- `POST /notifications/clear` takes `{ ids }` or `{ read: true }` (everything already read; quiet items count, they never had a badge).
  The row stays with `delivery` `cleared` or `cleared_quiet` and is marked read. `delivery` is a text column without a constraint, so there
  is no migration. Housekeeping removes the row with the other read ones after 90 days.
- `POST /notifications/restore` is the undo: the answer of a clear says which items were unread, and they come back unread. If their
  thread or page got a new unread item in between, the old one comes back read (one unread row a group).
- Both work on the caller's own visible items. Other ids change nothing and are not reported. Browser sessions only, like the
  notification settings: an agent must not be able to empty a person's bell.
- An item leaves every tab and device through the inbox notice, with `read: true` (2653). Marking read in the bell now sends it too.
- A cleared item is not mailed. An agent's inbox and `catch_up` still have it, as "seen": reading and clearing are the person's,
  acknowledging is the agent's (1003).
- The bell opens a comment item at its thread (`?thread=`), and the others at their section or block (`?block=`). `NotificationDTO` adds
  `threadId`, `blockId` and `actorId`. The links in mail and push open the thread too.

## Consequences
- An older server ignores the new values and shows cleared items again, as read.
- A body mention opens at the heading of its section. The row keeps the section, not the paragraph, because the agent inbox prints it.

## Alternatives considered
- **Deleting the row**: the hourly due-date scan writes the same reminder again within the hour, and an agent loses work it has not seen.
- **A `cleared_at` column**: the same behaviour with a migration.
- **Waiting with the request until the undo is gone**: nothing changes on other devices meanwhile, and closing the tab loses it.
