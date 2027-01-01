# 3221. The timeline of an agent is read from what is kept anyway

- Status: Accepted
- Date: 2026-12-31

## Context
The Team agents page says what an agent holds now and counts what it did today. What it did in order (took, changed, asked, finished and on what grounds) is spread over the activity
screen, histories of rows, comments and suggestions.

## Decision
- `GET /api/workspaces/:id/agent-timeline?userId=&client=` answers for one AI, which is a person and the name of an app, as on the Team agents page. No new table and no
  new writing: it reads `page_changes`, `row_changes`, `section_leases`, `comment_questions`, `section_suggestions` and `write_basis`, 30 days back.
- Changes of one page on one day of the reader are one item, with the sections or properties that were changed. Rows made by one call are one item. A status that was set is an item of
  its own; the last closing of a task that is done now carries its evidence and the pages it was written from (ADR 3160).
- **Only pages the reader may open now.** Every statement passes `visibleTo` and leaves out the trash; lines from when a page was private stay with its owner. What is missing is not counted or
  mentioned, also when access was lost later (as ADR 3130). Relations are not named among the changed properties: the change may be one to a row the reader does not see.
- For people of the workspace, in the web app. An agent gets 403.
- It says what is recorded and nothing else: no state is guessed from silence, nothing is said of what an agent thinks or reads.

## What is not recorded
- When a claim on a section was made and ended: it is there while it lasts. For rows both are written down (ADR 3222), since 0.48.
- Which connection made a change of the text of a page: `page_changes` has the person and the name of the app. Two connections of one person with the same app name are one AI here.
- What an agent read. Reads are kept in memory only.
- What an agent was asked to do outside of Inkling.

## Consequences
- The whole window is read for every page of the answer. At most 4,000 lines of each source are read; when there are more, `since` says from when on the timeline is complete.
- `row_changes` has no index on time or person, so an AI that wrote little has the whole table walked for it. With 300,000 lines in it and 300,000 changes of pages within the 30 days (10,000 a day) an answer took 0.06 to 0.28 s
  on a laptop (Postgres 16). That is no reason for an index that every write would pay for. The name an API token gives its app is looked up first: asked for each line, as at first, it made the planner test what a
  line tells before whose it is, and the history alone took 420 ms.
- What was reverted is collected once for the 30 days, not looked up for each line: with 5,000 rows, 100,000 lines of each log and 300 reverts an answer took 0.2 s instead of 11 s (median of 5, Postgres 16 on a laptop).
- A page that changes again while somebody pages back moves up, and can be missing from the older part.

## References
- apps/server/src/agentTimeline.ts, apps/server/src/routes/teamAgents.ts, packages/shared/src/teamAgents.ts
