# 3181. A task is not closed over a change its agent has not seen, once

- Status: Accepted (extends [3180](3180-an-agent-hears-what-others-changed-of-what-it-read.md))
- Date: 2026-12-31

## Context
Some models read past a line at the end of an answer. The moment where it matters most is the one before "done": after it nobody looks at the inputs again.

## Decision
- When an agent sets the status of a task to one that means done (`taskBoardOf`, `taskStateOf`) with `update_row`, and something **that has to do with this task** was changed by others and not seen by it, the call is refused once: nothing is
  written, and the answer says what changed, as in 3180: five places with what is new in them, the next forty by their ids. What is beyond them is counted, and comes up once more
  at the end of a later answer as in 3180 (three places, and how many more). Rows of which there were too many to compare are named by their ids as well, and hold the task: one of them may have changed.
- That is: the row itself, the pages it was written from (`from`, kept or in this call), pages named in its Evidence, and pages this worker read and wrote for it. "For it" is what it wrote under the name of the task
  (`as="TASK-12/2"`), or without another task's name since it made the row or first wrote it.
- What was told at the end of an earlier answer is unread as well (3180), so it holds a task.
- **The same call goes through the next time**, whatever has changed meanwhile, and a change that was named never holds the row again. An automation that repeats a refused call closes its task. Each worker is asked for itself, but a row is
  held three times at most until it is closed, whatever names come. A hold that nobody comes back to ends after a day, and a connection with 200 rows held is not asked for more.
- Only a change the ring holds counts, with somebody else as its author. After a restart, or when cells were lost, the task closes and the answer has the line of 3180. When the look fails, the task closes.
- People are not asked, nor are connections over REST.

## Alternatives considered
- **Refuse until it was read again**: a page that somebody types in all day would keep a task open for ever.
- **Only say it after closing**: that is what 3180 does already.
- **All unread changes, whatever the task**: an agent that read forty pages would be held for things of other tasks.

## Consequences
- An agent that closes tasks may see one more answer with `isError` for a task. Its text says what to do.
- Closing a task costs one query more, and those of 3180 when something changed.
