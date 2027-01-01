# 3230. A task whose question was answered waits for the agent, not for a person

- Status: Accepted
- Date: 2027-01-01

## Context
The text for an agent (ADR 3133) says: what you cannot decide, ask on the task and set its status to "blocked". The person answers, and on the Team
agents page the goal went on saying "Blocked" in red, among what waits for a person, until the agent had read its inbox and written the
status, minutes later or never. The number was not late: `blocked` counts the rows whose status cell says so, and it did.

## Decision
- The cell is not written by the server. It belongs to whoever set it, the agent's next write names the version it has read, and a person may have meant it.
- `GET /workspaces/:id/team-agents` says of a blocked task `answered: true` when the line of the row history that set the status is of an agent
  connection, that same connection asked on the row, and a person answered after that line. An open question on the row, a status set by a
  person or by another connection, or one the agent wrote again after the answer: blocked as before. So is a task whose connection is gone (revoked, run out, its
  person no longer a member): no agent will go on with it.
- Such tasks are not in the run's `blocked` but in `answered`. The page shows "Answered", without red, and does not stop at it with "Next". On the picture of the
  order the task looks like one that can start: its agent can go on.

## Consequences
- The board itself, its columns and its flow view, shows the cell as it is: "Blocked" until the agent changes it.
- Without a line in the history (it is kept for a while only) a task stays blocked.
- One query more for a reader who sees blocked tasks without an open question.

## References
- apps/server/src/agentRuns.ts (`answeredSince`), apps/web/src/pages/TeamRuns.tsx; agentRuns.db.test.ts
