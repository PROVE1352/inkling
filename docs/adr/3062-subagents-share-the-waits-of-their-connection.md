# 3062. Subagents share a connection: 16 waiting calls, 64 for an account, one read a second

- Status: Accepted (changes the limits of ADR 1551)
- Date: 2026-12-25

## Context
`changes_since(wait)` was limited to 4 waiting calls per connection. All subagents of a session use the connection of the agent that
started them, so the fifth worker that watched the board got `wait skipped`, and polled. A waiting call costs nothing by itself, but a change
its reader may not see (a private page, another workspace) wakes it for a read that finds nothing, and it waits again: as
often as the change log commits, inside a tool call that counts once.

## Decision
- 16 waiting calls per connection, and 64 per account, which had no limit. 256 for the process as before.
- After a read that found nothing, a wait is not ended again within one second (`CHANGE_REREAD_MS`). A change it should see comes
  back at once as before when it is the first thing that happens, and at most a second later otherwise.

## Consequences
- The most a connection can make its waiting calls read is 16 times a second. Before, it was 4 times the number of commits a second.
- One account can hold a quarter of the places of the process.
- Tests: `connectionUsage.test.ts`, `mcpTools/agentEfficiency.db.test.ts`.
