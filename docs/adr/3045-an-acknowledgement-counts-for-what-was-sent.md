# 3045. An acknowledgement counts for what was sent

- Status: Accepted
- Date: 2026-12-25
- Amends: 1926, 2200 (what "0 unsynced changes" was taken to mean)

## Context
When the provider's `unsyncedChanges` gets back to 0, the device copy clears its unsent mark, a page that was left lets go of its
connection, and the "not saved" sign goes. Checked in a browser with the network cut, nine of ten pages written offline arrived **without
their text**, all reported as uploaded.

Edits typed without a connection are queued one by one and go out as soon as the socket opens, before the document has signed in (the sync
gate is still asking). Then the sync starts and Hocuspocus 2.15 sets the count to 1, for the one answer it expects. The server answers the
queued edits first. The first of those answers makes the count 0, the provider is let go, and the document's state, which was to follow, is
never sent. The queued edits alone are of no use when what they were typed into was not on the server either.

This is older than pages made offline. On 0.29: edit a page without a connection, close the app, open it again still without one, type on, go
to another page. When the network came back the server got neither edit, and nothing on the device was marked as unsent any more. Only opening
that page again brought the text to light, as a recovery item ("the server's history differs").

## Decision
`countAcksExactly` (`lib/ackCount.ts`) is put on every provider of `openCollab`. An edit goes out by itself only after the server has asked
for our state on this connection and has been answered. Until then it is part of that state, which is sent whole, with one answer. Other
tabs of the browser still hear of it at once.

Which connection "this" is, is read from the socket (the number Hocuspocus gives each one, and whether it is open), not from events. A line that
dies without a word (a laptop that slept, another wifi) is given up with 'disconnect' and no 'close', one that breaks before its first message
has 'close' and no 'disconnect'. The first version listened to 'close' only. After a silent death it went on counting for answers the old
connection had lost: "not saved" stayed for good, and a page that had been left never let go. Nothing is put in Hocuspocus's queue for the next
connection any more: a socket that is closing took edits there, and their answers made the count 0 before the sync, or less than 0, which
is "not saved" for good as well.

When the device's network comes back or its tab is looked at again, the shared socket tries at once instead of at the end of its pause between
attempts, which grows to 30 s (`lib/reconnect.ts`): within a second, each device at another moment, and at most every 3 s.

## Consequences
- Fewer messages after an outage: a hundred letters typed offline were a hundred updates followed by the whole state again.
- It leans on names inside `@hocuspocus/provider`. The package is pinned, and `ackCount.test.ts` drives the real provider and
  the real server through every way a connection ends, and through random orders of them.

## Alternatives considered
- **A patch of the package**: the same few lines, in a place that is harder to test.
- **Listening to 'disconnect' as well as 'close'**: enough today; one that comes late would stop a healthy connection from sending.
- **Trusting 0 only after `synced`**: `synced` is set by the same count.
- **Asking the server for its state vector before clearing the mark**: a request per page and still the wrong moment to let go.

## Amended in 0.46: a silent line ends for every page on it
`ackCount.test.ts` failed once on a busy machine: everything acknowledged, and the server without the text. The pages of a browser share a
socket, and the server pings each page on its own. When one ping stays unanswered (30 s; 0.4 s in that test) Hocuspocus lets go of that page
only, and closes the socket with the last one. If the line comes back in between, the socket lives on and the browser is not told.

- In that test nobody had to sign in, and there was no database. The next edit then opened the page again, empty, and was acknowledged
  although what it was typed into was missing.
- In the app signing in is required, so the edits wait in a queue of the server and are never acknowledged: the page stays "not uploaded yet",
  and gets nothing of what others write, until the socket ends. Nothing is lost: the text and its mark stay on the device, and a page that was let
  go of has been stored.

The server now closes the whole socket when a ping stays unanswered (`endSilentLines`, `collabUnload.ts`), as it does already for a page that needs a
newer app or a full workspace. The browser connects again and syncs every page on it.

The test requires signing in and stores what leaves memory, like the app, and only what is about the time to sign in runs with the short time.

## References
- apps/web/src/lib/ackCount.ts, reconnect.ts, collabSocket.ts; apps/server/src/collabUnload.ts, ackCount.test.ts,
  apps/web/src/lib/reconnect.test.ts
