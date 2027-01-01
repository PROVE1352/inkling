# 3222. When a row was claimed and how it was let go is in its history

- Status: Accepted
- Date: 2027-01-01

## Context
A claim on a row (ADR 3080) is a line of `section_leases` that goes when the claim ends. Afterwards nothing said that an agent had the row: the timeline (ADR 3221) had claims that
last and those given back with a word on how it went (ADR 3220). Given back without one, or simply never given back, there was no trace, and that is what one wants to know of a task that went wrong.

## Decision
- A line of `row_changes` when an agent takes a row, and one when it lets go, in the same transaction as the claim. The kinds:
  - `claim_taken`.
  - `claim_released`: the holder gave it back and said nothing on how it went. With a word there is the `ended_*` line of ADR 3220 instead.
  - `claim_revoked`: a person freed it in the web app. When they say how it went, their `ended_*` line comes as well.
  - `claim_lapsed`: its time ran out. `at` is when that was, not when it was noticed: by the next one who takes the row, by who gives it back late, or by housekeeping a day later.
  - `claim_gone`: its connection was removed, ran out or was blocked. `claim_demoted`: the connection may only suggest since (ADR 2040).
- **A claim that is made to last longer leaves no line**, by claiming again or by writing to the row. So there are two lines for a claim, however long it lasts.
- The line names the holder, also when somebody else ended the claim.
- **They are no changes of the row.** What counts as one is a list (`isChangeSql`), so the history people see, undo, "done by somebody else since" and paging pass them over. They go past the change feed, the
  ring of change notices (ADR 3180), `updated_at` and the version of the row. They carry a call id of their own: what undoes a call never meets them.
- The 500 lines kept of a row are counted apart for changes and for the rest. An agent that claims a row all day does not push old values out.
- Nothing is made up for the time before: a claim whose line is missing has an end and no beginning.
- Claims of connections that are gone end at once in the revoke routes, else in housekeeping. Before, they held nothing but stayed until their time was up.

## Why in the transaction
The cells of a row travel to the history in the queued op of the writer's transaction, so that the history never says something the row does not. A claim has no such op, and one line is cheap: it is
written where the claim is. When it cannot be written the claim is not made, or not ended, and the agent hears an error instead of working on without a trace.

## Not recorded
Claims on a section of a page: `row_changes` is the history of rows, and the change log of pages is a feed that others read. They are in the timeline while they last.

## References
- apps/server/src/claimLines.ts, apps/server/src/rowClaims.ts, apps/server/src/rowHistory/record.ts
- Tests: apps/server/src/claimLines.db.test.ts
