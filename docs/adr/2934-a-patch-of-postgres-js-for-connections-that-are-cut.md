# 2934. A patch of postgres.js for connections that are cut

- Status: Accepted
- Date: 2026-12-25

## Context
A run of the database tests stopped for good: every connection of the pool was idle, and one `BEGIN` had no answer. postgres.js (3.4.9) keeps the queries
of a connection in three places, and the object lives on when its socket closes. What it still holds then goes to the next socket:
- a socket that fails says `error` first and `close` a moment later. `error` refuses the queries there are, but the connection still counts as busy, so
  what is asked in between goes to it. After an error, `close` refuses nothing. The first answer on the next socket then takes that query from the
  list as if it had been sent, and it waits for ever, with its connection and its place among the transactions (ADR 2931);
- or that first answer settles it: a `BEGIN` that was never sent succeeds, and its statements run outside a transaction. Queries also got the
  answer of another one;
- the bytes not sent yet stay too, with a timer that never fires again, so the next connection does not get to say hello for the 10 s of `connect_timeout`;
- the server's last error (57P01) stays and is given to the first query after the reconnect;
- code that goes on after its transaction was cut writes to a socket that is `null`, which ends the process (our `db/txEnd.ts` prevents that one);
- `end()` waits for ever for a connection that is cut meanwhile.

Measured with a proxy that cuts 70 % of the connections at a time while 30 loops write and read:

| | cuts | never answered | wrong answer | half a transaction | errors that end the process |
|---|---|---|---|---|---|
| driver as it is (resets) | 300 | 1 | 5 | 1 | 29 |
| through our `db`, driver as it is (resets) | 1,800 | 0 | 0 | 1 | 0 |
| patched driver (resets, ends, `pg_terminate_backend`) | 3 x 1,000 | 0 | 0 | 0 | 0 |
| through our `db`, patched driver (the same) | 2 x 600 | 0 | 0 | 0 | 0 |

Two more faults with the same list need no cut:
- a query that cannot be sent (a value that is `undefined`, 65,534 parameters or more) was on the list already. The query that ran got its error, and
  another one never got an answer;
- a `BEGIN` that was sent as the hundredth query of a connection did not get the connection. `sql.begin` failed, the transaction stayed open, and what
  others wrote on that connection afterwards was in it.

## Decision
`patches/postgres@3.4.9.patch`, applied by pnpm; each change is marked `inkling`.
- From `error` on, and while there is no socket, a connection refuses what it is asked.
- On `close` it refuses everything it holds and forgets its buffer, timer and last error. Only the query that asked for the connection is kept for the next
  attempt, as before: it has not been sent.
- A transaction and a reserved connection end with the connection: what they ask later, or still have waiting, is refused.
- `end()` counts a connection that closed as ended.
- A query that cannot be sent leaves the list and gets its error itself.
- A `BEGIN` that was sent has its connection, however long the line is.

Nothing that was sent is sent again: whether it ran cannot be known. The caller gets the error, as for any query on a cut connection.

## Alternatives considered
- **Only refusing in `close` what `error` left**: one line, but 4 of 200 cuts still lost a query to the other ways.
- **A time limit of our own around each query**: the caller would hear of it, but a `BEGIN` that seems to succeed or a wrong answer is not noticed by it.
- **A socket of our own** (the `socket` option) that says `error` and `close` together: a failed connect then never returns its place in the pool.
- **Another driver**: all queries and types go through this one.

## Trade-offs
- The patch belongs to one version. pnpm refuses to install when the version changes and the patch no longer fits, also in Dependabot's pull requests: then
  drop the patch and run `db/postgresDriver.db.test.ts`; what passes needs no patch.
- Only the ES module that the server loads is patched, not the package's CommonJS and Cloudflare copies.
- Not touched, since the server does not do it or it hurts nobody else: the first connection of `reserve()` does not read the array types; a cut in the
  moment when COPY input ends; an address with several hosts; a server that closes each connection at once, where `connect_timeout` does not end the attempts.
- A `for await` over a cursor still ends without an error when its connection is cut between two parts. The server uses no cursors.
- A host that disappears without closing the connection is noticed by TCP keepalive only, as before.
- When a table changes while the server runs, a statement that a connection had prepared before is asked again by the library, but not inside a
  transaction: there it fails once on each connection (`cached plan must not change result type`). Not measured without the patch. An update of
  Inkling restarts the server after the migrations, so it does not meet this.

## Consequences
- Tests: `db/postgresDriver.db.test.ts` cuts connections through a proxy, and checks what must stay as it was (many queries down one connection, cursors,
  large results, savepoints, reserved connections, COPY, LISTEN after a reconnect). `txPool.db.test.ts` has a time limit for each test.
- The Docker build fails when the server's dependencies do not carry the patch.
