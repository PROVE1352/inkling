# 3175. A goal on the Team agents page shows the order of its tasks

- Status: Accepted
- Date: 2026-12-31

## Context
The Team agents page lists goals and, opened, the tasks that say something (ADR 3130). Whether the rest waits for these could be seen on the board only.

## Decision
- `TeamRunDTO.flow` holds the tasks of a goal that come before or after another of it, when there are any and no more than 60. The opened goal shows them as
  the flow view does, without tools. Tasks without an order that say something are listed under it as before.
- The tasks passed the reader's `visibleTo` like every number of a run. A link to one that did not is left out.
- `waitsFor` counts every open row the reader sees before a task, those outside of the goal too. A task held up from outside does not read "can start".

## Consequences
- More than 60 tasks in an order are looked at on the board.
- A link between tasks of two goals is not drawn here.

## References
- apps/server/src/agentRuns.ts, apps/web/src/pages/TeamRuns.tsx
