# 2824. A write a deadlock ended is done again

- Status: Accepted
- Date: 2026-12-25

## Context
Several people and agents write to the same rows of a database at once: that is what a shared database is for. Every write takes its locks in one order (tree, access version, pages), but
what follows from a write does not always fit in: a two-way link touches the rows it links to, pasted cells touch many rows, foreign keys lock the pages they point at. Now and then two writes
wait for each other, and after a second Postgres ends one of them. Writing a cell, changing properties and voting were done again then. Renaming, making rows, pasting, moving and trashing
were not: with two each of pasting, writing a cell, renaming and making rows at the same rows for 20 seconds, 13 or 14 requests were answered with 500.

## Decision
- `writeTx` (db/index.ts) is `db.transaction` that starts over when it was the victim, up to 4 times. Everything that writes pages, or what hangs on them, for a request uses it: pages, rows,
  views, row templates, order, locks, access, links, suggestions, comments, handwriting, versions, and the indexes of a page. `withTreeLock` is built on it.
- Its function starts from nothing each time. It assigns to what is outside and does not add to it.
- Who may write is checked inside, at each try (`gateWrite`, ADR 1071): between two tries a second goes by, and the person may have left, the database been locked or the connection blocked.
  Writing and adding several rows only checked before the transaction until 0.33. What a write compares with, such as who was assigned before, is read there too, once the rows are locked.
- What follows a committed write does not throw. Naming the client on the log of an import (`markCreatedVia`) is a transaction of its own: were it answered with "nothing was written", the
  import would be sent again and the pages be there twice. The pages carry their client from the insert on, so that only the log goes without when it fails.
- What is still a deadlock after the last try is answered like a lock that took too long (ADR 0807): 503 `WORKSPACE_BUSY` with Retry-After. Nothing was written.

And fewer of them, where it is cheap:
- A write of several rows locks them all in id order before it reads or writes one: pasted cells, and both sides of a two-way link (`lockRows`). Pasted rows used to be locked in
  whatever order the plan gave. The lock is a statement of its own. As part of the UPDATE that needs it, it left 13 deadlocks in 20 seconds once other writes put foreign keys on the same
  rows: a paste came to wait for a row it had locked itself, behind a write that waited for the paste.
- Links are read before they are locked, so one that another write adds in between can still end in a deadlock (1 to 4 in 20 seconds of the load below). That write is done again.
- Rows are locked `FOR NO KEY UPDATE`. `FOR UPDATE` also keeps out everything that only points at the page through a foreign key (a comment, a link, a notification), and waits for it.
  Creating a public link keeps `FOR UPDATE`, since the token is a key itself.

## Alternatives considered
- **Doing every transaction again, in `db.transaction` itself**: some add to lists of their caller or start work elsewhere, and would do so twice.
- **Doing the request again**: a request can have several transactions, and the first may have been committed.
- **Only avoiding deadlocks**: worth doing where it is cheap, but foreign keys and links leave some.

## Trade-offs
- A write that is done again takes a second longer, the time Postgres waits before it looks for a deadlock.
- Signing in, account and workspace administration keep `db.transaction`: they do not meet the writes of pages. One that does is answered with the 503 above.

## Checked by
- `deadlockRetry.db.test.ts`: sixteen ways to write, each with a deadlock at the first try, a real deadlock, and one that never ends.
- `rowGate.db.test.ts`: seven changes of who may write, between the checks and the write and between two tries.
- `rowLocks.db.test.ts`: the order, and that a write does not wait for a foreign key.
- `apps/server/scripts/concurrent-writes-bench.ts`: the load above.

## Links
- apps/server/src/db/index.ts, errors.ts (`lockTimeoutError`), pageTree.ts (`lockRows`)
- [ADR 0800](0800-page-tree-lock-and-depth-cap.md), [ADR 1071](1071-workspace-access-version-and-write-gate.md)
