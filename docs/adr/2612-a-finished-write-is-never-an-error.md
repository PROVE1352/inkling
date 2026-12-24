# 2612. A tool whose write is done never answers with an error

- Status: Accepted
- Date: 2026-12-24

## Context
After writing, most write tools read something for their answer: the instructions that apply, statuses of people, the
row as stored. When one of those reads failed (a 429 above all, whose hint is "wait and retry"), the whole call answered
`Error: …` without the id. The agent did what the error said and wrote a second row or page. `create_row` also stored a
person's agent connection with a second request, so a failure there left half a row.

## Decision
- `AfterWrite` (`mcpTools/core.ts`): reads after a write go through `read(what, fn, fallback)`. A failure becomes one
  line, `Note: this is written, do not send it again. Not shown because reading it back failed: …`, next to the
  id. JSON answers carry it as `note`. Without a failure the answers are byte-identical to before.
- `create_row` sends the agent connection with the row. `createRow` checks and stores it in the row's transaction, with
  the rules and notifications of `PATCH /pages/:id/props`; a connection that may not be assigned makes no row.
- The 429 hint says that the refused request wrote nothing. An unexpected failure in a write tool says that it is not
  known whether it was written and to read first.

## Alternatives
- **Only an idempotency key.** Planned for 0.29. It covers the case this cannot (the answer itself is lost), but an
  error for a finished write would still be wrong.
- **Drop the reads.** The instructions line and the new version save the agent a call.

## Consequences
- A new write tool reads after its write only through `AfterWrite`.

## References
- apps/server/src/mcpTools/core.ts, apps/server/src/mcpTools/agentContext.ts (`contextAfterWrite`),
  apps/server/src/rowTemplates.ts, apps/server/src/mcpTools/mcpFixes0281.db.test.ts
