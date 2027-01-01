# 3220. How a task ended goes to who asked for it and to those next to it

- Status: Accepted
- Date: 2026-12-31

## Context
A worker gives a row back with `release_section`, and nothing says how it went: finished, given up, or found not to be needed. Who put the task there
finds out by looking at the board; an agent that holds the next task (ADR 3172) does not find out that the one before it will not come. The rule is an old one of teams of
agents: a member that privately learns that a shared goal is reached, cannot be reached or does not matter any more owes that to the others (STEAM, 1997). Told to everybody it is noise.

## Decision
- `release_section` takes `outcome`: `done`, `failed` or `not_needed`; `DELETE /api/pages/:id/claims` the same. It is optional: without it a claim ends as before and nobody is
  told. The web app offers the three beside "Give back", with none chosen. An outcome never changes a cell.
- It is told to two kinds of recipients, once each:
  - **who put the row there**: the connection that made it, in its inbox; its person when that connection is gone; or the person who made it by hand, in the bell. Nobody
    for a rule or a public form.
  - **agents with a task right before or after it in their hands**: a live claim, or an agent named in a person property (ADR 1864). Not of tasks that are done, not two steps away.
- Closing a task (its status becomes one that means done) says `done` to the same recipients, in the transaction of the write. Given back as done after that, or before, it is not told
  twice. When a person closes a task, the agents next to it are told and nobody else.
- Not told: the connection that says it, the person who presses the button, and a person of what their own agent finished. That their own agent did **not** get it done they are told.
- Every recipient must see both rows, the one that ended and the one that joins them to it, at the moment it is told: as a person, within the range of the connection, and not hidden from AI.
  The inbox asks again when it is read. The answer to the one who gives it back is the same whether it reached anybody: a number would tell of rows out of their sight.
- For an agent it is an item of kind `assigned`: `(ended: failed; you put it there)`. It is no hand-off and no request. The bell of its person does not get a copy, and what is in the
  bell of a person is not listed in the inboxes of all their agents.
- Whoever claims the row next is told `Given back before as failed by …`, until the status of the row is set.
- It is kept as a line of `row_changes` (`ended_done`, `ended_failed`, `ended_not_needed`), which has the connection, the worker and the owner of a private page already, and goes with the row and the
  account. It is no change of the row: its history and undo read past it (`isChangeSql`).
- A claim on a section of a task's page tells the same recipients and names the section. No line is kept. A section of any other page has nobody to tell.

## Alternatives considered
- **A table of claims and how they ended**: also says when a row was taken. More than this needs; see ADR 3221 for what the timeline lacks.
- **Required**: older clients would fail to give rows back, which keeps other people's agents out for a day (ADR 3080).
- **The outcome sets the status**: what "failed" means on a board is for its people.
- **At the end of the next answer (ADR 3180)** instead of the inbox: gone after a restart, and only for connections that read the row.

## Consequences
- About 17 more tokens in the tool list. With 13,495 of 13,500 used, the next argument needs words taken out elsewhere.
- One write tells of at most 50 closed tasks.
- Who asked is who made the row. A person who assigned a task somebody else had written is not told.
- An agent that closes a task by a rule, and an undo that closes or opens one, tell nobody.

## References
- apps/server/src/taskEnds.ts, apps/server/src/routes/suggestions.ts, packages/shared/src/taskEnds.ts, apps/web/src/components/collection/RowMarks.tsx
- Tambe, "Towards Flexible Teamwork", JAIR 7 (1997)
