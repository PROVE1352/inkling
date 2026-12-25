# 2930. A transaction never asks the pool for a second connection

- Status: Accepted
- Date: 2026-12-25

## Context
`db.transaction` keeps one of the pool's connections (10 until 0.28.2) until it ends. A helper called in it that queries `db` instead of `tx` needs a
second one. That works until ten requests do it at the same moment: each holds a connection and waits for another that only the others can give
back. postgres.js waits without a limit, so nobody is answered, readiness included, until Postgres ends the idle transactions (60 s) or the
lock waits (10 s). The helpers had `exec: Exec = db`, or no such parameter at all, and nothing said when it was forgotten. The
code had 17 such statements, 15 of them in 0.28.1 already, most reached only in one branch: a refused write, a first use, a name to look up.

## Decision
- **Rule.** Inside a transaction every query uses `tx`, also in the helpers called from it. Nothing there waits for another server or a
  password hash.
- **Guard** (`db/txGuard.ts`). When the server runs from its sources (tests, `pnpm dev`), the pool's client is wrapped: `AsyncLocalStorage` marks the
  code that runs inside a transaction, and a query or a second transaction on the pool from there is a finding, with the line that made it and the line that
  opened the transaction. Requests to other servers (Node's diagnostics channels) and password hashes (`noteWait`) are findings too. Each is printed as
  `[tx-guard] …` and the process ends with exit code 1, so the test file fails. One request at a time is enough to find it.
- The built server (`dist/`) does not install it; `noteWait` and `notAwaited` are empty functions there.
- **Exception.** `notAwaited(fn)` runs work that is started in a transaction which does not wait for it. It has one use, the edit of an open
  document under the write gate (`aclVersion.ts`): the edit can start the document's store. A new use says why nothing waits.

## Fixing a finding
1. The value belongs to the transaction (it must see its own changes, or what its locks protect): give the helper an `exec` parameter and pass `tx`. Make it a
   required parameter when most callers are in transactions; with `= db` a forgotten one compiles.
2. The value does not depend on the transaction, or is slow (a hash, a request, a file): get it before the transaction opens.
3. It is a follow-up (a notice, a recount): do it after the commit.
4. A failure of the query must not end the transaction: run it in a savepoint, `tx.transaction(…)`, as `tapConfig` (`slack/config.ts`) does. An error that
   JavaScript catches still aborts a Postgres transaction.

## Alternatives considered
- **A lint rule**: the wrong `db` is usually three calls away from the transaction. A call-graph search with the TypeScript compiler was used once to check
  the guard; it does not see calls through registered hooks, and it reports branches that cannot happen.
- **Throwing at the wrong query**: many callers catch errors and go on, so the test would stay green.
- **Making `db` use the open transaction by itself** through `AsyncLocalStorage`: work that is started there and runs on after the commit would use a finished
  transaction, and a reader could not see which connection a query is on.
- **A larger pool**: the same stop with more requests.

## Trade-offs
- Only what a test runs through is found. When something is missed, ADR 2931 limits the damage: a query on the pool finds a free connection, and
  a second transaction inside one stops other transactions, not plain reads, until Postgres ends the idle ones after 60 s (measured with twelve at once).
- Shared promises are not seen: a transaction that waits for work another request started outside (a cache being filled) is not a finding.

## Consequences
- Tests: `db/txGuard.test.ts`; `txPool.db.test.ts` sends sixteen of each such request at once; every `[db]` suite runs with the guard.
