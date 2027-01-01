# 3233. The first screen says what is due, what waits for me and what goes on

- Status: Accepted
- Date: 2027-01-01

## Context
The home of a workspace was two large buttons, what is due today, and the eight pages edited last. After an AI had added rows to a database, those eight were all rows of it. What waits for the reader was behind the bell, the threads and the pages with suggestions; what AIs are doing was on Team agents.

## Decision
- From the top: search and new page beside the name; the next seven days; what needs the reader; what AIs are at work on; the pages edited last; the Later list. A part with nothing in it is not drawn. Without pages the screen is as it was.
- The week comes from `/due`, which the sidebar asks for anyway. What is late is a number in today's box.
- `GET /workspaces/:id/home` is one answer for the rest, for people in the web app:
  - `needs`: open questions of AIs to me (`openQuestions`), pages with open suggestions I may decide on (`capsFor`), comments that name me and still have their badge, in open threads. Questions first, because an AI stands still until it has an answer.
  - `tasks`: runs (ADR 3130) with a task that is in progress, blocked or claimed, and claimed rows outside of runs. Blocked first. Only what was written down: names, status, counts, when it began, an open question. No word about what an AI is doing at this moment.
    A blocked task whose question a person answered is "Answered" here as in Team agents, and not among the blocked: both ask `answeredSince` (ADR 3230).
    The answer has at most 50 of them and the number of all.
  - `recent`: for the pages edited last, the first line of the text and who edited (`pages.edited_by`, ADR 2141). The list itself is made from the list of pages the app holds, so it is there at once and offline.
- Rows of one database that follow each other are one line with the name of the database, and a database has one such line, its latest. Server and app count them alike; when the database is not visible to the reader nothing is joined.
- Every statement passes a door of `sight.ts` by itself. A guest gets mentions and `recent` of the pages shared with them, without the names of editors.
- Nothing asks by the clock. The answer is read again after a change of the list of pages, a notice of the inbox, and a change of the boards it was read from; while AIs are at work also every three minutes, as every list that is announced (ADR 3125). Coming back shows the last answer at once.
- An answer that fails is asked for once more. Then the screen says so, with a button: no answer must not look like nothing to do.
- On the first visit the lists wait up to 0.8 s for the answer, so that nothing is pushed down a moment later.

## Consequences
- What is due today is not ticked off on this screen any more: a press opens it.
- An edit of the text names its editor a few seconds after it was stored, when the page was indexed.

## References
- apps/server/src/home.ts, apps/server/src/home.db.test.ts, apps/web/src/homeApi.ts, apps/web/src/components/HomeLists.tsx, apps/web/src/components/HomeWeek.tsx, apps/web/src/lib/recentPages.ts
