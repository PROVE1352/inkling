# 2623. `add-rows` can be interrupted and run again

- Status: Accepted
- Date: 2026-12-25

## Context
An agent's shell often stops a command after two minutes, and a connection can break after the server wrote the rows and
before its answer arrived. Running the command again must add what is missing and nothing twice.

## Decision
- **Everything is checked first**: columns against properties (`--map "Column=Property"`), options, numbers, dates, lengths.
  An unknown column or a missing option stops before the first row. People and links can only be checked by the server.
- **`create_rows`** ([2643](2643-create-rows-all-or-none.md)) takes 200 rows a call, all or none. Long cells make smaller
  batches (1 MB). A refused batch names the lines of the file. From ten batches on they are spread out, 24 a minute, so the
  person's browser at the same address keeps working.
- **A journal per server, database and file** (`~/.inkling/add-rows/`) gets a line with the batch's row hashes and its random
  `key` before it is sent and one after the answer, each flushed to disk. The same command adds what is missing. Rows are
  compared by content, so a file that grew adds only its new rows, and two equal rows count as two. `--again` starts over.
- **A batch without an answer is sent again with its key**, twice within the run and once more at the start of the next one.
  The server adds it once, whichever of the requests arrived. When the file has changed so that those rows are not in it
  any more, the command stops and `--skip-unknown` or `--resend` decides.
- `rowWriter.ts` is the only place that knows the tool. A server older than 0.29 has no `create_rows`: the command says so.

## Alternatives
- **Look the rows up by title and time**: the first version did this with `create_row`, which has no key. It needed ten
  seconds per lost answer, and another person adding a row with the same title in those seconds was taken for us.
- **Write the row number into the database**: needs a property the person did not ask for.

## Consequences
- One wrong row holds back its batch of 200, not the batches before it.

## References
- apps/cli/src/ai/addRows.ts, rowInput.ts, rowWriter.ts, apps/server/src/cliAi.db.test.ts
