# 3173. An agent does not start what waits, and is given what came before

- Status: Accepted
- Date: 2026-12-31

## Context
With an order on the board (ADR 3172) an agent could still take any row. Refusing alone makes it ask again; and an agent that begins the next task
knows nothing of what the one before came to, unless somebody tells it. In an experiment with agents working in turn, one line that explains
the change just finished let the next agent put right 82% of the work that no longer fitted (arXiv 2609.25396).

## Decision
- A task can start when its status is one to do and every task before it is done. Tasks in the trash hold nothing up.
- An agent that sets a row to "in progress", adds it so, or claims it while something before it is not done gets 409 `ROW_WAITS`: the IDs it
  waits for, and up to three tasks that can start now. A row that is at work already, which a person may have decided, can be claimed.
- Going back is no way round it: when an agent undoes its own change and a task would be in progress again while something before it is open, the
  status stays as it is, with the reason `waits`; the other cells go back. What the same undo closes or opens counts.
- A decision (ADR 3132) among the rows before a task holds nothing up: it is never "done".
- The refusal is decided with the row locked; what could be started instead is read after the transaction has ended.
- What is open is gathered once per statement, not once per row, so that a board of 5,000 rows answers about as fast as one of 1,000.
- People are never refused. The flow view shows them what a task waits for.
- An agent that starts a task is told what the tasks before it came to, a line each with ID, title and evidence, the nearest first, at most five. These
  are members' words and stand in the block for data. After a claim they are not said a second time.
- An agent that closes a task hears which tasks can start because of it, and when the evidence is empty, that it is.
- `"Comes after" is done` is a condition of the filter language: nothing is left to wait for. `query_rows` says which of its rows cannot start yet
  and gives the filter for those that can, unless an id in it holds more than letters, digits, `_` and `-`: ids are free text of members. The descriptions of the tools are as long as before; the text for the coordinator (ADR 3133) says it too.
- **Rows somebody may not see count for nothing here.** A task that waits only for a hidden one can start, as far as that agent goes. A refusal
  without a reason, or a task missing from the list, would tell of the hidden row. What lies behind a hidden row is not given as a result either.

## Alternatives considered
- **"Waits for something you cannot see"**: tells that there is something.
- **A tool that hands out the next task**: see ADR 3063.
- **Refuse to close a task without evidence**: agents then write anything into it.

## Consequences
- An agent with less in sight than its colleagues may start too early. Who hides a task that others wait for has to know that.
- `todo` to `done` in one step is not refused, nor are a move to "blocked" or "review".
- Automations and sheets do what a person set up and are not refused.
- Each `query_rows` on a database with an order costs one more query.

## References
- apps/server/src/taskOrder.ts, apps/server/src/mcpTools/orderText.ts
