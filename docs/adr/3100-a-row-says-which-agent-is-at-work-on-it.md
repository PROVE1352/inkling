# 3100. A row says which agent is at work on it

- Status: Accepted (shows people the claims of [3080](3080-a-claimed-row-is-one-workers-until-it-ends.md))
- Date: 2026-12-25

## Context
Agents saw in `query_rows` who holds a row. A person who looked at the same table saw nothing, edited a row an agent was
half way through, or gave the same row to a second agent. The number of open questions of agents was sent with every row
and shown nowhere.

## Decision
- `RowDTO.claim` is what `rowClaims` gives an agent, for a whole table in one query, plus `person` and `client` apart. The
  names follow the rule of that function; a page guest is told only that an agent is there.
- The claims of a table are part of its ETag. An open table asks every 15 seconds as before, so a claim appears and goes
  without a reload. One that runs out is no write: the screen decides by the clock (`lib/rowClaim.ts`, one timer for all).
- Beside the name of the row in a table, on a card, in a list: an icon and the name of the worker, else of the app. Where
  there is no room the name gives way before the title does. An open row has the same in its bar, not over the text,
  because ink is stored by its distance from the top. Pressed, it says whose agent it is and offers to free the row.
- No lock and no colour of a warning: people are never stopped.
- Open questions stand at the same place, in the amber of "an AI waits for an answer".

## Alternatives
- *A column of its own*: takes room in every table for something most rows never have.
- *A message on the socket for each claim*: a table has no socket; the poll it already makes is one request.

## Consequences
- A claim is seen up to 15 seconds late. The table's poll makes one more small query.
- Calendar and timeline do not show it: their bars have room for a name only.
