# 3118. An open database asks for what changed

- Status: Accepted (goes on from [0752](0752-http-caching-policy-and-conditional-gets.md))
- Date: 2026-12-27

## Context
A screen with a database open reads it every 15 s. When nothing in the workspace changed the answer is 304. When anything did, a cell or a page
somewhere else, all rows come again: 4.5 MB for 10,000 rows.

## Decision
`GET /pages/:id/collection?since=<rev>`:
- **The server makes the whole answer as before** (`rowsForViewer`, the views, the names for a guest) and then leaves out what the client has. It
  compares a digest of each finished row and of each linked page. So the rules for limited rows, links, votes, open questions and the sign of who
  is at work on a row are in one place still, and something new on a row needs no word here.
- **`rev` is the digest of the content**, not of the moment or the request. Two answers with one `rev` are the same, so changes are never put
  into another answer than the one they were counted from. (The ETag cannot serve for that: it is made before the rows are read.)
- **The digests of answers given are kept in memory**, 48 bytes a row, 32 MB for all, for one viewer each. After a restart, or when they were
  pushed out, the whole answer comes, as it does when more than half of the rows changed.
- **The client puts the changes into the last answer itself**, not into what is on the screen, which may be ahead of it by a cell just edited.
  Both share the rows, so it costs a list of references. If the two do not fit it asks for everything.
- Without `since` the answer is the one of before, byte for byte: older tabs, tools and scripts go on.

## Alternatives considered
- **Only the refs or the constant fields apart**: about half of the bytes, for each change again.
- **Rows by `updated_at`**: a rollup, a formula, a vote, a limit or a question changes what a row says without touching its row.
- **Only reading the changed rows in the database**: would save the server's time as well (it is the same as before), but has to know for each
  kind of value what it depends on. Not needed for what people on slow lines wait for.
- **Pushing changes over the live connection**: the same question of who may see what, asked at another place.

## Consequences
- The time on the server stays, plus the digests; writing and packing 4.5 MB is saved.
- The other readers of a database (inline views through `/collection/query`, one row, the public page) are as they were.

## References
- packages/shared/src/collectionDelta.ts, apps/server/src/collectionDelta.ts, routes/collections.ts, apps/web/src/lib/collectionPoll.ts, api.ts
  (`collectionQuery`); collectionDelta.db.test.ts (random steps, three viewers), collectionPoll.test.ts, scripts/collection-poll-bench.ts
