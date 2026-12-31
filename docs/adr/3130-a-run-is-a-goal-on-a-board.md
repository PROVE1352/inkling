# 3130. A run is a goal on a board, and Team agents starts with one line for each

- Status: Accepted
- Date: 2026-12-27

## Context
Several people each have an agent that directs others. The Team agents board (1862, 3101) said which sections and rows each
connection holds and what it edited. It did not say what they are trying to do, how much is left, where they are stuck, or what they wait
for from the reader. Agents already share work in databases with IDs and sub-tasks (2147), and a worker names the task it works for (3081).

## Decision
- **No new object.** A run is a row without a parent task that an agent connection made, in a database with an ID property, sub-items and a
  status with an option that means done (`taskBoardOf`, shared). Boards of the older template and boards people made count as well. What an
  option means is read from its id (built-in board), else from its name.
- Who made it is the connection the row history wrote down, not a name the agent gives. A decision (3132) is no run. Several rows
  without a parent added in one call are tasks for anybody; one alone is a goal, for half an hour even before it has tasks, afterwards when it has
  tasks or a worker named it. A name counts only in a claim on a page the reader sees (for the answer to an agent: that everybody sees).
  Else a goal would come and go with work on a private page.
- `GET /workspaces/:id/team-agents` gains `runs`: tasks at any depth, left, blocked, stopped (a claim that ran out before the task was done),
  open questions, and which of them ask the reader. Every row passes `visibleTo` first: a task the reader may not see is missing from the
  numbers too, and the time of the last change, the order and the names of workers come from the rows that are left. A worker named after another goal is shown by its
  app alone, for the reader may not see that goal. Touched within 7 days, closed ones since the start of the reader's day, at most 40.
- On the screen one line a goal, before everything else: what asks the reader, then what stands still, then what goes on, then what was closed today.
  The line says why it waits. Pressed: the questions with their answers to pick, and the tasks that say something. Questions
  asked elsewhere follow below, so that everything that waits for the reader is on this screen.

## Alternatives considered
- **A table of runs with start and end**: an agent that stops never ends it, and it would say again what the row says.
- **Every row an agent made without a parent**: a list of ten open tasks would be ten runs.
- **A count of hidden tasks** ("2 more you cannot see"): tells that they are there.

## Consequences
- Agents that do not use a board do not appear as runs; they stay in the list below.
- A goal is known a moment after it was made; until its history line is stored the page's own "created via" stands for it.
- At most 20 boards, the 5,000 rows touched last of each. A read costs one query a board and three for all of them.
- Lines of the row history are kept for a while only. Of an older goal the row still says that an app made it, not which connection.
