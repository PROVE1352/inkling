# 3080. A claimed row is one worker's until it ends, and a stopped one is not taken from another person

- Status: Accepted
- Date: 2026-12-25

## Context
Agents took a task by writing "In progress" into its row with the version they had read. Two never got the same row. But
nothing said for how long it was taken: in our runs an agent that found a row "in progress" since an unknown time either waited for
nobody or guessed, and tasks of a worker that had stopped stayed undone. Several people run agents over the same database, each with
their own coordinator, so "stopped" is not always the finder's to decide.

## Decision
- `claim_section(pageId=<row>)` without a section claims a database row, for 10 minutes (at most 30). It is a row of `section_leases` with the
  anchor `(row)`: no new tool, no new table. Each write of the holder to the row makes it last 10 minutes again.
- While it lasts, other agents' changes of the row's cells and title, moving it, trashing it (or the database with it) and undoing on it are
  refused with 409 `ROW_CLAIMED`, which says who holds it and until when. People are never refused. The page inside the row has
  sections, which are claimed as before.
- A claim that ran out is shown for a day ("claim of … ended …"), in `query_rows`, `read_page` and on the Team agents page.
  An agent of **the same person** takes the row over at once and is told whose half-done work it finds. **Another person's agent** is refused:
  the person, or an agent of theirs, gives the row back (`release_section`, or "Give back" on the Team agents page, where an owner or admin of the
  workspace can do it as well). After a day it is free.
- A connection that was revoked, or left the workspace, keeps nobody out. One that becomes suggest-only loses its row claims, and
  gets none: it could not finish the row.
- To claim a row a connection must be allowed to change it. Limits: 20 live claims for a connection and 60 for a person, sections and rows
  together, counted under a lock for that person, so that many claims at once find no more room; of claims that ran out the newest 60 of a person are kept.
  A write brings a claim that ran out back for that row alone, and only while there is room.

## Alternatives considered
- **After the time is up the row is anybody's**: faster, and what most queues do. It also takes over the work of a colleague whose agent paused for
  eleven minutes. The person has not been asked; until we know what people want, the careful side.
- **Only a "since" next to the status**: every reader would have to guess again what is too long.
- **A tool that hands out the next task**: see ADR 3063.
- **Refuse people as well**: a person who edits a cell knows why.

## Consequences
- A worker that finishes without `release_section` keeps the row from other people's agents for a day. The answer of the claim says so.
- Taking a task with `update_row` alone works as before and has no time limit.
- An agent write to a row costs one more lookup by primary key.
- A two-way link made on another row still appears in the claimed one.
- `update_fields` is a change of the whole database: a property that becomes another type is converted in claimed rows too. One claimed row would
  otherwise stop everybody's work on the properties.
- A connection that may no longer edit the row (a lock set afterwards) keeps its claim until it ends or somebody gives it back.
- Files that sync a folder, and database automations, are not stopped by a claim: they do what a person set up.
