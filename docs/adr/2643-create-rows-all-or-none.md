# 2643. create_rows: many rows in one call, all or none

- Status: Accepted
- Date: 2026-12-24
- Amends: 1181 (one create path for rows), 1524 (links in the row's transaction), 2000 (profiles), 2612 (a finished write is
  never an error)

## Context
Adding 67 rows took 67 `create_row` calls and about four minutes, nearly all of it the model writing calls; each answer
repeated the values just sent. One call made about six requests inside, all counted against the person's 300 a minute.
The batch route used for paste drops values that do not fit without a word and skips templates and automations, so it
could not simply be exposed.

## Decision
- **Tool** `create_rows(collectionId, rows, template?, inputs?, key?)`: 1 to 200 rows, `{"Title": …, "Property": …}`. It takes
  `create_row`'s place in the tool list. `create_row` stays registered and callable until 0.30 (`RETIRED_TOOLS`), is in no
  list and names its successor: sessions opened before the update keep working.
- **One create path**: `createRows` in `rowTemplates.ts` makes one row or many, and the single create is that with one row.
  Template, defaults, prompts, IDs in order, links (two-way sides too), `agent:` cells, assignments, webhooks, the change
  log and the automations it starts, placement, locks, limits, suggest-only connections and the connection's range are
  therefore the same code.
- **All or none**: names and values of every row are checked before anything is sent, the rest inside one transaction under
  the tree lock. Any problem writes nothing and every problem is listed, equal ones once: `rows 2-3: "Status" (select):
  expects one of: …`. What the single route drops silently (a value of the wrong type, a link to a row that is not there
  or not visible) is an error here; a hidden row reads like a missing one.
- **Requests**: linked titles are looked up together (one request per target database), so a call makes 3 to 6 requests
  whatever the number of rows.
- **Route** `POST /api/pages/:id/collection/rows/many`, 30 a minute, 8 MiB.
- **Key**: with `key` (up to 100 characters) the row ids are made from person, collection, key, position and content
  (`rowKeys.ts`). The same call again finds the first row by primary key and answers with the first result. The same key
  with other rows is refused (409 `ROWS_KEY_USED`). Two calls at once are ordered by the tree lock. **It holds as long as
  the rows exist**, the trash included, over restarts and new sign-ins, with nothing stored and no limit on the number of
  keys; after the rows are deleted for good the key is free. Rows of the first call that are in the trash or moved are
  counted, not made again.
- **Answer**: one line per row, `12 1a2b3c4d v=8f3e…`, plus only what the server filled in (template values, the ID); a value
  all rows share is said once. `update_row` and `create_row` no longer repeat the values sent either.
- **For programs**: the result's `_meta["inkling/rows"]` holds `{ status: added | repeated | refused, rows: [{id, version}],
  gone, problems: [{row, message}], max }` with full ids and 1-based row numbers. Clients do not show `_meta` to the model,
  so it costs the agent nothing.
- **Template bodies**: indexing one takes about 60 ms. The first 10 are indexed before the answer, the rest right after it,
  one batch at a time (200 rows with a six-section body: answered after 1.5 s instead of 12.4). Shutdown waits up to 3 s
  and the boot backfill picks up missing sections.

## Measured
200 rows of 5 properties (`agent-tasks-bench.ts`), and 200 × 200 (`createRows.db.test.ts`):

| | before | after |
|---|---|---|
| calls | 200 | 4 of 50 rows, or 1 |
| tokens the agent reads | 17,269 | 1,368 (−92%) |
| tokens the agent writes | 13,023 | 7,964 (−39%) |
| server time | 6.4 s | 0.2 s |
| 200 rows × 200 properties, one call | | 0.3 s, 3 requests inside |

## Consequences
- One wrong row holds back the whole batch. That is the point: the agent never has to work out what went in.
- A row cannot link to another row of the same call; parents go first.
- An automation on "row added" runs once per row, up to 200 times per call.

## Alternatives considered
- **Write the good rows, report the rest**: the agent must then build a second list, and a retry doubles rows.
- **A table of keys with an expiry**: a migration, a cleanup job, and a window after which a retry doubles rows.
- **Keep both tools listed**: 340 tokens in every session for a call the new one covers.
