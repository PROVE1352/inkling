# 2870. query_rows counts and groups on the server

- Status: Accepted
- Date: 2026-12-25
- Amends: 0934 (collection query tools), 1602 (chart aggregation)

## Context
"How many are done?" had no short answer. `query_rows` said `25 row(s), more available`, never how many, so an agent paged
through the rows (at most 200 a call) and counted them itself. Models miscount long lists. The charts already group and
measure rows for a viewer, but `create_chart` puts a picture on a page and gives the agent no number.

## Decision
- **Every row answer says the total**: `25 row(s), more available; total 312`, on every page. The new part comes after the
  wording that clients read. It is known without a query when the page holds all matches; else one `count(*)` with the
  conditions of the rows. A count slower than 1 s is left out and the rows still come.
- **`groupBy`** (a property; a date takes `Due:day`, `:week` or `:month`) answers with one line per value and the number of rows,
  no rows. **`measure`** (`sum`, `avg`, `min`, `max` and a number property) adds a number per group and over all rows, and
  works without `groupBy`. `filter` and `under` apply as for rows. "No value" is a group, last.
- **One aggregation**: `charts/aggregate.ts` reads the rows; `groupRows` gives it the filter of `query_rows` as a condition.
  What a chart can group, a query can.
- **Numbers are the caller's own.** The rows pass `visibleTo` like those of an answer and of a chart, so private rows, rows
  outside a connection's range and blocked workspaces are in no total, group or sum. A link to a hidden row and a person
  who is not a member count as no value and are not named. The answer says `row(s) you can see`, so that an agent does not
  report its number as everyone's.
- Property, option, person and row names stay inside the data block; the total line outside has numbers only. Two people or
  linked rows with one name get their short id.
- `sort`, `fields` and `cursor` with a group are refused, not ignored. At most 50 groups (`limit` up to 100); the line says how
  many are left out.
- `inklingctl rows` takes `--group-by` and `--measure`, also as `--json` and `--csv`.

## Measured
500 rows, "how many are done": 8 calls and 5,457 tokens in default pages, or 1 call and 3,453 with `limit=200`; 1 call and 80
tokens with `groupBy`. All statuses: 3 calls and 8,824 tokens before, the same 80 now. Tool list: 13,041 → 13,136 tokens.

20,000 rows: a row answer 67 → 81 ms (the count), `groupBy` 68 ms.

## Consequences
- A row in a multi-select or relation group is in each of its groups; the line says so when it happens.
- Date groups come oldest first, so a long history cut at the limit loses its newest days: filter by date or group by month.
- Long texts are grouped by their first 99 characters, as in charts.
- A query that ran into the 3 s limit answered 500: the error code sits in the error drizzle wraps around it. It is
  `QUERY_TIMEOUT` now, here and for charts.

## Alternatives considered
- **A new tool** (`count_rows`): about 300 tokens in every session for the same filter syntax.
- **SQL from the agent**: every permission rule would have to hold for any query a model writes.
- **`count(*) OVER ()` in the row statement**: counts only what comes after the cursor.
