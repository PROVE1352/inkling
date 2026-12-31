# 3046. An open page waits for the sync check; "not uploaded" goes only once the server has the text

- Status: Accepted
- Date: 2026-12-25
- Amends: 2201 (three failed checks reopened the page), 3045 (what else a count of 0 can mean)

## Context
Text was written offline, the page left and opened again. The socket connected, but `/sync-check` failed three times (503, 429, or a line that
came back for a moment). The gate then gave the document up. Giving up counts as "nothing here can be saved by waiting" for the "not uploaded"
sign, so the editor's session ended at once; it ended with a count of 0 unacknowledged changes, because nothing had been sent, and the
device copy took that for "the server has it" and cleared its unsent mark. The text was still on the device, without the mark that keeps a
cleanup from deleting it.

## Decision
- **0 means acknowledged only on a synced document** (`isAcknowledged`, `lib/ackCount.ts`). A page that is let go clears its mark only then.
- **No answer is not a reason to give an open page up.** The gate of an open page goes on asking (`waits`), 1 s apart and then up to 30 s, spread
  by a quarter; the watchdog of a document that does not sync asks as well, every 10 to 20 s. Nothing is sent and nothing is reopened, so the
  cursor and the undo steps stay too. It stops when the page is let go or another account signs in. An answer that says no (no access,
  restored, read-only) is handled as before.
- **What the person sees meanwhile**: "Not uploaded yet", with "Saved on this device" on it, for as long as there is something unsent, and
  otherwise "Disconnected" after three questions without an answer, although the socket is up. The page can be read and written. There is no
  message to close and no button: it goes on by itself.
- One question at a time. Every connection asks the gate anew; the later call takes over and the earlier one never signs in.
- **The socket is opened again once there is an answer** (`withSocket`, `lib/reconnect.ts`). The server sends away whoever has not signed in within
  30 s (4401), and Hocuspocus does not come back from that by itself. A page with a socket of its own (opened twice, or left and opened again) waits
  for its check longer than that.
- **At most 1 MB goes in one message** (`lib/splitUpdate.ts`). Over 2 MB the server closes the connection (1009), which Hocuspocus takes as
  final too, and every other page of the tab is on it. Now that text written offline goes up whole (ADR 3045) that is within reach. A larger state
  or edit is sent as several updates, each with its own answer. A single piece that is larger by itself (over a megabyte pasted into one
  paragraph) goes alone; over 2 MB it is not sent, the page stays "not uploaded yet" and the others go on.
- **After an offline start the lists are asked for as soon as the network is back** (`askWhenBack`), and three more times within 7 s while there is
  no answer. The next poll could be 20 s away, and until then the app said it was offline and did not offer to bring kept edits back.
- **Trying again on request keeps its distance** (`lib/reconnect.ts`, ADR 3045). `connect()` starts the socket's pauses over at one second, so
  changing tabs on a dead server made a try each second. Every try counts now, also the socket's own, and after one that was asked for
  the next ones are at least 3 s apart.

## Alternatives considered
- **Only the check on `isSynced`**: the mark stays, but the page would still be thrown away and opened again every 10 s, with its cursor and undo
  steps, for as long as the server is overloaded.
- **Asking the person after some time**: there is nothing for them to decide.

## Consequences
- A page whose check never succeeds (a second factor is due, the session ended) stays open and unsent until that is settled.
- Without `waits` the gate gives up after three, as before (an upload of a page nobody has open).

## References
- apps/web/src/lib/offline/gate.ts, components/CollabEditor.tsx, lib/ackCount.ts, lib/reconnect.ts; lib/offline/offline.test.ts ("G"),
  apps/server/src/ackCount.test.ts, lib/reconnect.test.ts
