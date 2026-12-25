# 2931. Transactions leave two connections free, and reads have places of their own

- Status: Accepted
- Date: 2026-12-25

## Context
Transactions could hold all 10 connections of the pool. That happens without the mistake of ADR 2930: while a long import holds the tree lock of a
workspace, ten writes to that workspace each keep a connection for up to 10 s (`lock_timeout`), and nobody else's page opens meanwhile. Searches, `/query`,
database queries and charts run in transactions too, for their `SET LOCAL`, although they only read.

## Decision
- Transactions take a place before they ask the pool for a connection (`db/txSlots.ts`, around the client's `begin`): 12 at once, at most 10 that write
  and at most 10 that only read. The pool has 14 connections (`db/index.ts`), so two always serve what is outside transactions: sessions, plain reads,
  `/api/health/ready`.
- Ten of a kind is what the pool allowed before. Neither kind can take every place: a search does not wait for writes that wait for a lock, and slow
  searches leave room for a write.
- The caller says that a transaction only reads: `readTransaction` (`withSsdPlanCosts` uses it). Postgres opens it `READ ONLY`, so a write that slips in
  fails (25006) instead of using the wrong place.
- Without a place a transaction waits in line, without a limit in time, as it did for a connection before. The ones that have a place end by
  `lock_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout`.

## A limit in time was tried and taken out
The first version, never released, refused a transaction that got no place within 10 s with 503 `SERVER_BUSY`. A review found that this lost work
which used to succeed late. Whoever waits is often not a request that a person can send again: an index pass left links, tags and tasks unwritten and
counted as done, an automation run disappeared without a trace, flagged text went out without its mark, and an agent whose text was already written was
told to send it again. ADR 2933 repairs those places for a real failure of the database; making failures more common gained nothing, because the
cause of the endless wait is gone (ADR 2930).

## Alternatives considered
- **8 places in a pool of 10**, reads included: a search took 9.8 s instead of 24 ms while eight writes waited for a lock.
- **No places for reads**: slow searches could then take the two free connections.
- **Places per workspace**: one busy workspace can still take all ten places for writing and make other people's writes wait. Reads go on, so this
  waits until it is seen.

## Trade-offs
- Four more connections to Postgres, 16 in all (docs/OPERATIONS.md, "Database timeouts").
- Imports, zip exports and copies take at most two places: the heavy-job slots (ADR 1240) limit them before they reach the pool.

## Consequences
- Measured on the built server with 20 page writes waiting in one workspace: lists, search and page bodies of another workspace took at most 16 ms, against
  20 to 30 s in 0.28.2. A write of the other person took 20 s in both.
- Tests: `db/txSlots.test.ts`, `txPool.db.test.ts`.
