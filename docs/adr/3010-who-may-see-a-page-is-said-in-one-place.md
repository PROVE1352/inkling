# 3010. Who may see a page is said in one place

- Status: Accepted
- Date: 2026-12-25

## Context
`visibleTo` was meant to be the one condition for "this person may see this page", and most reads used it. But about
40 raw statements spelled `scope = 'shared' OR created_by = …` themselves, and about 20 more asked `scope = 'shared'`
to mean "goes to everyone". Pages that only some roles see (3012) add a third answer. Each copy left behind would be a
way around it, and the copies stood where nothing else guards: notifications, mail, push and sockets run without a request.

One of them was wrong already: the auto-accept job applied a suggestion of a person who could no longer see the page.

## Decision
`sight.ts` holds the condition. A read passes one of these:

| Door | For |
|---|---|
| `visibleTo(person)`, `findVisiblePage` | queries on the `pages` table, one page |
| `seesPageSql(alias, person)` | raw statements; the person may be a column |
| `seesLogSql(alias, person)` | rows of the change log |
| `openToAllSql(alias)`, `openToAll(page)` | what goes to nobody in particular: public pages, webhooks, Slack, agent instructions |

A door judges by the person it is given, never by "the current request".

`pageInRangeSql` is not a door. It narrows a request to the range of a connection, a guest's pages and what AI may see, and knows neither private nor limited
pages. The test took it for one at first, and three statements that told titles of limited pages passed (the current page of a rotation, the default place for
new pages of agents, runs of automations).

What one person sets up and others read is computed for the readers. A chart on a published page is allowed by a manager, and once the workspace has a limit its numbers come from the pages every member sees (or from a database in that manager's own Private section that links to no other).

`sight.test.ts` reads the source of the server and fails when
- a file other than `sight.ts` spells the condition, or
- a statement reads pages, their text or their history and names no door. Statements that may do so (the page was
  checked before, the walk returns only ids, an index job) are counted per file with the reason. A new one changes the
  count, and its author has to choose a door or say why not.

## Consequences
- Nothing changed for anyone: the same database read by the code before and after gives the same answers (3011).
- The count is a tripwire, not a proof. It cannot tell a wrong reason from a right one; the leak tests ask the routes.
