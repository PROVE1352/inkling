# 3223. The timeline of one agent is a screen of its own

- Status: Accepted
- Date: 2027-01-01

## Context
The server tells what one AI did (ADR 3221). Team agents is about now: each AI is a name, what it holds and what it did today. A list of thirty days does not fit under a name.

## Decision
- The name of an AI on Team agents opens `/w/:id/team-agents/:userId?app=<name>`: by day, newest first, 50 at a time. AIs with nothing in hand can be opened too. The name of the app is in the query because it may hold any character.
- One line for a thing: the page, what happened in words, and the time; from and to where both are known. A claim and its end are one line.
- A closed task and a question open in place: the evidence, the pages it was written from, the question and its answer. Everything else leads to the page.
- **Only what was written down.** No picture of an agent at work, no state read out of silence, no estimate. Under the list stands one line: what was recorded in the last 30 days, without talks with the AI. The rest is in the guide.
- When there is more than is read (4,000 lines of a kind) it says from when on the list is complete. That things are missing because the reader may not see them is never said (ADR 3130).

## Consequences
- How many tasks it holds now comes from Team agents, without those on pages the reader cannot open.
- The list is read again when the window is looked at, not on a clock.

## References
- apps/web/src/pages/AgentTimelineView.tsx, apps/web/src/lib/agentTimeline.ts
