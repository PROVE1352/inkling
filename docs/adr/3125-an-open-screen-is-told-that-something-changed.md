# 3125. An open screen is told that something changed

- Status: Accepted (goes on from [0707](0707-polling-conditional-get.md) and [2557](2557-claims-and-suggestions-reach-open-pages-at-once.md))
- Date: 2026-12-27

## Context
In nine hours of a team's use the server answered 35,800 requests, and more than eight of ten were open tabs asking whether anything had
changed. Almost always nothing had. A tab asks for comments and suggestions every 15 s, for the list of pages every 20 s, for section
marks and notifications every 30 s and for Later and threads every 60 s. And what somebody else did is seen half such a pause later on average.

Notices exist for comments, suggestions and the bell. Each is a call in the code that writes, so a write that lacks the call is told to nobody.

## Decision
**The database is asked once a second whether anything was committed, and what.** (`liveChanges.ts`)
- The question is `pg_current_snapshot()`: no table is read. If it is the same as a second ago nobody committed anything, and that was all.
  With nobody connected not even that is asked.
- Otherwise the rows written since the last snapshot are found by their `xmin`, among those that open screens show: the comments,
  suggestions, claims and change log of the open pages; the notifications, Later items and followed threads of the people online; the pages
  of their workspaces. A route, an agent over MCP, an automation, a webhook, a script: no writer has to know of it, now or later. A
  transaction that takes long is found when it commits, whatever committed in between.
- A deleted row leaves nothing to find, so the rows are counted as well.
- What belongs to a page goes out on its document (`{t:'comments'}`, `{t:'suggestions'}`, `{t:'sections'}`), what belongs to a person on the
  inbox (`{t:'changed', k:['pages'], ws:[…]}`). A message says what to ask for, not what happened; the request that follows passes the same
  checks as ever.
- **Not each time.** The first changes are told as they come, two seconds apart at least. When they do not stop, a tab is told about as often
  as it used to ask (every 20 s for the list of pages) until it has been calm for a while. An edit of a page's text changes nothing in the list but the time of the edit: that is told every 20 s at most.
- The notices that exist stay. They are sent the moment something is written; the watch then looks at once, and the browser makes one
  question of both.

## Alternatives considered
- **A call in every place that writes**: there are dozens, and the one that is forgotten is the one nobody notices.
- **A hook on the server's database client**: sees a statement, not whose rows it touched, nor whether it was committed.
- **Triggers with NOTIFY**: say all of it, but need a migration, cost every write, and take a lock at commit.
- **The change log or the outbox**: hold edits of text and events for notifications, not a page moved, a comment resolved or an item read.
- **Logical decoding**: would be exact, and needs `wal_level=logical` and a slot that fills the disk when nobody reads it.

## Consequences
- With `SINGLE_INSTANCE=0` it is off and tabs ask as before. It would find the writes of another process too, but such a setup is not tested.
- Not covered, and as before: the rows of an open database (15 s) and one row's properties: they depend on formulas, votes, links and
  questions of other databases, so there is no short list of rows to look at (covered since [3183](3183-an-open-database-is-told-that-it-changed.md)). Also the board of team agents, which is asked only while it is
  open, and requests for AI access (5 minutes).
- The name of a person or the title of a page inside a notification follows with the next answer, three minutes later at the latest.
- A look costs one or two statements over indexes and a pass over the pages of the workspaces in use. Numbers in docs/PERFORMANCE.md.

## References
- apps/server/src/liveChanges.ts, liveConnections.ts, collab.ts; liveChanges.db.test.ts
