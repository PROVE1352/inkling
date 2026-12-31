# 3017. Every way out is on a list, and tried

- Status: Accepted
- Date: 2026-12-25

## Context
One place judges who sees a page (3010), and a test fails when a statement goes around it. Four answers still told of limited
pages when they were first asked: the activity feed showed an author the changes of a page they no longer saw, the Later list and the board of agents named
hidden pages by id, and marking a page read said how many notifications it had. Each used the condition; each then said "something you
cannot see", which is fine for a private page and not for a limited one.

## Decision
`waysOut.ts` lists the ways the server tells somebody of pages. The tests compare the list with the source and try each entry.

| Way | Tried by |
|---|---|
| GET routes, reading POST routes, exports, public links, link previews, the calendar feed | asked as eleven kinds of people; each page has a word of its own that must not be in the answer (`pageLimitLeaks.db.test.ts`) |
| Routes that change something | asked about a hidden page and about one that never was: same status, same text (`pageLimitWays.db.test.ts`), or listed with the reason why they say nothing of pages |
| MCP tools | the same two ways |
| CLI | uses only routes on the lists |
| Bell, mail, push, webhooks, Slack posts, commands and link previews, reminders | every event kind, queued before the limit and after (`pageLimitOutward.db.test.ts`) |
| Socket messages | the kinds in the source are the listed ones; none carries an id or a text (`pageLimitSockets.db.test.ts`) |

Asking every way is not enough: an answer without a limited page in it proves nothing when there was none to tell of. A review found seven
leaks behind that, in runs of automations, the default place for agents' pages, rotations, invitations, public charts, the feed after a purge, and a race between a
limit and an invitation. Asked this way, the tests found two more by themselves: a member's view of a database named a hidden row in its filter, and the refusal
to move a page named the hidden, locked page below it. So the tests also hold that

- the world they ask about has, for every column of the database that can name a page, a row that names one the asker does not see, or the column is listed with a reason;
- every reading route has answered somebody at least once, and every changing route has done its work once on a page the asker does see, next to hidden ones;
- a changing route asked that way names none of the hidden ones.

A new route, tool, event, mail or socket message that is not on the list fails the test. A new GET route is asked without being listed.

The download of a server backup is the one exception: it is the whole database, for administrators of the server.

## Consequences
- The test asks thousands of questions and takes minutes.
- An answer that differs only by its time or its size is not noticed.
