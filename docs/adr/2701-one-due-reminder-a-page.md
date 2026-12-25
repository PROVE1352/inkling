# 2701. One due reminder a page

- Status: Accepted
- Date: 2026-12-25

## Context
The same page was in the bell several times as "due today", one and two weeks old. The hourly scan writes one reminder a page and day, and:
- it took **every** date property of a table row for a due date, so a row with a start and a due date was announced on both days;
- it did not look whether the row was finished;
- a page with tasks for several days gets one on each of these days, and a moved date another one;
- "due today" was the text for good, and unread reminders were never removed.

## Decision
- A row is due on the date the due view shows: the property named like a due date, else the first one with a value. Finished rows are left
  out by the due view's rule (`rowDueDate`, `rowDone` in `md/dateItems.ts`).
- The bell shows the newest reminder of a page only, and for 7 days. A newer one hides the older ones even after it was cleared. The due
  view keeps listing what is overdue.
- After its day the item says "Was due December 18". A reminder about tasks names them and opens the page at the first one.
- Housekeeping removes reminders after 90 days, read or not.

## Consequences
- The rule applies when the list is read, so what is already stored gets shorter with the update.
- A row whose only date is not a due date is still announced, as it is in the due view.

## Alternatives considered
- **Removing the older reminder when a new one is written**: does nothing for the rows that are there, and an undo could bring two back.
