# 2932. A transaction ends with its connection

- Status: Accepted
- Date: 2026-12-25

## Context
A stop as in ADR 2930 left more behind than slow answers. Postgres ended the idle transactions after 60 s, the requests got their connection and went
on, and two things followed that were measured on 0.28.1 with twelve new share links at once:
- the pool lost about two of its 10 connections each time; the third time some requests were never answered, and only a restart helped;
- one page was shared although its request had answered 500: the page had its link, the audit event was missing.

Both come from postgres.js (3.4.9). When a connection closes, `begin` fails at once, but the code in the transaction goes on. Its next statement, and the
ROLLBACK after it, are sent on the same connection object, which is back in the pool by then: the statement runs outside any transaction, and the object is
filed as "full" and never used again. Without a new connection yet it writes to a socket that is null, which ends the process. A restart of
Postgres in the middle of a transaction does the same.

## Decision
`db/txEnd.ts` wraps `begin`. A transaction is over once `begin` has settled, or as soon as one of its statements fails with an error after which the
connection closes: Postgres said `FATAL`, or the socket failed (`ECONNRESET`, `EPIPE`, any error of the driver with a `syscall`) or closed. The
statement hears of it before `begin` does, and code that catches errors goes on in between. A statement or savepoint of a transaction that is over
throws instead of being sent, and the end of its code is not passed on to postgres.js, so no COMMIT or ROLLBACK follows either. Errors thrown by the
code itself do not count, a missing file has a `syscall` too. This runs in the built server as well; it costs one comparison a statement.

## Alternatives considered
- **A patch of the package** (`patches/`): it has to be made again with each version. There is one now, for what cannot be mended from outside (ADR 2934).
- **Only removing the cause** (2930, 2931): a restart of the database is still a cause.

## Trade-offs
- A `tx` that is used after its transaction ended now throws; before, it ran on whatever that connection was doing. Nothing in the code did it.
- Two more of the driver's faults are not touched here but in ADR 2934: the first query after a reconnect failed with the old error, and a connection that
  was cut while it was made waited out the 10 s of `connect_timeout`.
- The caller still sees the driver's error (500). Whether the COMMIT arrived when the connection is cut during it cannot be known, as before: such a
  change is saved whole although the answer was an error.

## Consequences
- Tests: `txPool.db.test.ts` ends the connections of six transactions, idle in the middle, with and without a savepoint, and nothing is written after
  it; and cuts most connections fifteen times under load, after which no half of a transaction is there and the pool is as wide as before.
