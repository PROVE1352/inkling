# 2821. One tool call, one request or one automation run is one call in the row history

- Status: Accepted
- Date: 2026-12-25

## Context
"Undo what the AI just did" needs a unit. A tool may use several REST routes, a paste changes 500 rows, and an automation writes because of
somebody else's change.

## Decision
- **An MCP tool call** runs in a scope (`runAsRowCall`, `AsyncLocalStorage`) that every route it reaches through `app.inject` sees. All of them write the same call id.
  `inklingctl` goes through MCP, so one command is one call as well.
- **A request** outside such a scope (the web app, a personal API token) is a call of its own. A paste that changes and adds rows is two.
- **An automation run** always opens its own scope. It is started by the outbox, possibly inside the request that caused it, and would otherwise be undone with it. It carries no
  connection key: an agent cannot undo what a rule did after its change.
- An undo is a call too, with the id of the one it undid.
- **A call can carry a label** (`agent`, at most 80 characters): which run or worker inside the connection made it, for people who run several agents on one connection. It is the
  caller's own word. It is stored and given back with the history, and decides nothing: who may read or undo depends on the account and the connection. No tool sets it yet.
  It goes when the account is deleted, and is left out where the person is not named (2766).

## Alternatives considered
- **A header with the call id**: a client could put its changes into somebody else's call.
- **Grouping by actor and time**: two tools running side by side would end up in one.

## References
- apps/server/src/rowHistory/call.ts, apps/server/src/mcpTools/meter.ts, apps/server/src/automations/runner.ts
- 1200, 2240, 2620
