# 2820. Old and new values of database rows are kept in a table of their own

- Status: Accepted
- Date: 2026-12-25
- Amends: 1650 (the change feed names properties only)

## Context
An agent that fills in the wrong cells left "Status changed" in the history: neither what it was before nor a way back. A page body can be restored
from versions; a cell, a new row or a trashed row could not. For that reason agents may not touch cells at all where their
edits wait for a person (2610).

## Decision
- **Table `row_changes`**: one line per row, call and event. `cells` holds `{ fieldId: [old, new, type] }` (the title under `title`), `kind` is `cells`,
  `added`, `trashed` or `restored`. With it: who, the client's name, the connection's key, where from (`web`, `mcp`, `api`, `automation`), the call (2821), the
  call an undo undid, and the owner if the page was private then.
- **Recorded by `recordPageEvents`**, in the op it queues for the change feed in the writer's transaction. Every path that writes a cell already calls it, so
  the history is kept if and only if the write is, and costs no round trip. The feed's consumer takes the lines out of the op and stores them, once.
  The change feed itself stays as it is: names, no values.
- **Only cells the write set out to change** are recorded, with the old values read under the row's lock. Every write of several rows locks them in id order before it
  reads them. An old value read without the lock is from before a write this one waited for: that person's cell stood in this call's history, and undoing
  the call took it back.
- **The history and the feed do not wait for each other.** A line that cannot be stored becomes an outbox row of its own (topic `history`) and is tried again there, up to 10 times in about three
  minutes, in the order of the writes of each page; the feed, webhooks and automations of that change go on. A feed entry that has to wait keeps no values.
- **A reader waits at most 2 seconds** for changes committed before it asked. If one of a row it may see is still on its way, the answer says so (`behind`), on the screen, through MCP and
  in `inklingctl`; an undo that would depend on it changes nothing (409 `ROW_HISTORY_BEHIND`). `changes_since` works as before.
- A value pair over 16 KB is noted without its values and cannot be undone.
- **Kept 90 days** (`ROW_HISTORY_RETENTION_DAYS`) and at most 500 lines of one row. Housekeeping deletes by id, which follows time, so there is no index on the
  date. A row deleted for good takes its lines along; deleting an account removes the lines only that person could read and the name from the rest.
- The values count toward the workspace's storage, like the texts of the change feed.
- **Not kept**: changes of properties and views, Google Sheets sync (thousands of rows every few minutes, written again at the next one), the other side of a two-way
  relation (it follows when the first side is undone), what a type change does to cells, a row that moves to another database, and one line per row when a
  whole database is trashed, restored or copied.

## Alternatives considered
- **Values in `page_changes`**: that table is read by the feed, activity, digests and webhooks, each of which would have to leave the values out. One that forgets is a leak.
- **A copy of the row per change**: several times the size, and an undo would have to work out which cell was meant.
- **The insert in the writer's own statement** (built first): 500 rows with four indexes and a foreign key made a paste of 500 cells 11 to 14 ms (about 50%) slower. Values taken apart and
  rebuilt in SQL on the way to the queue cost up to 14 ms as well, so the op passes them through and names the database once.
- **A trigger on `pages`**: sees every writer, but not who, which connection or which call.

## Consequences
- **When every line of what came after is given up**, the history does not know of it. If somebody wrote a cell twice after a call, ending at the value the call wrote, and both lines could
  not be stored in ten tries, an undo of the call takes that cell back. With one of the two stored, or another value in the cell, it stays.
- **A two-way link is one change, on the row it was made on.** The other row, whose cell changed with it, has no line, and its history does not show who linked it.
- About 340 bytes a line with indexes: 1,000 changed cells a day are some 31 MB in 90 days. A write answers as fast as before within the noise (docs/PERFORMANCE.md).
- Under a load that keeps the server busy without a pause the lines come behind the writes, like the change feed.
- The outbox holds values only while they wait, normally for milliseconds. A page deleted for good takes them along, a deleted account its name, and a line that is given up is deleted
  instead of staying for inspection. Such a change cannot be undone; the log says how many lines, without values.
- Background log lines and stored errors print a failed query without its values (`errorText`, `errorMessage` in errors.ts): text made with `String(err)` went past the filter on the console.
- Changes from before the update have no history.
- A new path that writes `props` and wants history passes `cells: rowCells(…)` with its `page_props` event.

## References
- apps/server/src/rowHistory/record.ts, store.ts, `rowChanges` in apps/server/src/db/schema.ts
- 1650, 2140, 2610
