# 3117. A live connection is read at a rate, and names on cursors come from the server

- Status: Accepted (goes on from [2541](2541-awareness-caps-per-connection-and-socket.md) and 2552)
- Date: 2026-12-27

## Context
What was left of C-L9: a socket could send as many messages as it liked and open as many documents as it liked, and the name on a cursor was
whatever the client said, so a member could write under somebody else's name (AWARE-1). The size and number of awareness states have had
caps since ADR 2541.

## Decision
On every server, with or without a storage limit (`collabSocketRate.ts`, `collab.ts`):
- **1,000 messages a second for each socket, 5,000 at once.** Past that the socket is paused until some fit again (`ws.pause()`): what follows waits in
  the network buffers of the sender, nothing is dropped and nothing closes. What the server had received by then waits in the process, in its order, and
  is handled at the same rate before more is read (since 0.42.1: `ws` hands on everything it holds after `pause()`, on Linux up to 180 KB, which let
  12,000 small messages through in less than a second). When the socket closes, what waits is handled first. Fast typing is 20 messages a second. The most an honest tab sends
  is what it passes back of other people's cursors: about 300 a second with 30 people moving at once.
- **500 documents open on one socket.** One more is refused like a page without access, the others go on. A tab has one socket for its page and
  every page embedded in it.
- **2,000 document names on one socket** that were named and not closed, signed in or not: Hocuspocus keeps a record of each. Past that it is cut.
- **`user.name` and `user.id` of an awareness state are those of the session.** The server replaces whatever else is in there, before anyone gets
  it. A state it applies was written by whoever sent it, also when it stands under another person's client id: what a tab passes on of others
  is an echo with an old clock and is not applied. When the right name is longer than the one sent, the message is written anew and handled
  in place of the first. A state without `user` stays without: nobody's name is shown then.

## Alternatives considered
- **Closing the socket past the rate**: all pages of the tab would reconnect and send again what was too much.
- **Dropping messages past the rate**, as is done with cursor moves (ADR 2552): fine for a cursor, not for an edit.
- **A rate for each person or address**: sockets of one address are capped at 40 already, and a school shares one.
- **Dropping a state with a wrong name**: someone renamed while their tab is open would lose their cursor.

## Consequences
- A name changed while a page is open shows the old one to others until the connection is made again.
- Whoever floods slows down their own tab only: everything of that tab goes over the one socket.
- Without a storage limit there is still no cap on the size of a document (ADR 2540).

## References
- apps/server/src/collabSocketRate.ts, collabAwareness.ts, collab.ts; collabSocketRate.test.ts, collabSocketRate.db.test.ts
