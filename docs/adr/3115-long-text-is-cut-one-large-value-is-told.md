# 3115. A long text goes up in parts; one value too large is told

- Status: Accepted (goes on from [3046](3046-an-open-page-waits-for-the-sync-check.md))
- Date: 2026-12-27

## Context
The server takes at most 2 MB in one message (`MAX_PAYLOAD`, collab.ts) and closes the connection over that. Since ADR 3046 a larger edit
is sent as several updates, so the endless reconnecting of B-L8 was gone. Two things were left. A single run of text over 2 MB (one paragraph)
could not be cut, and whatever could not be cut stayed on the device behind the words "Not uploaded yet", for good, without a reason. Edits
typed after it refer to it, so the server held them back and nobody else saw them.

## Decision
- **Text is cut anywhere** (`piecesOf`, `lib/splitUpdate.ts`): each part names the one before as its neighbour, which is what Yjs writes when it
  cuts a run itself. Never between the two halves of a character.
- **One value over 2 MB** (a data URL in a block's property) cannot be cut. It stays unsent and a message says to undo it, once.
- **After the undo what waited goes up.** A deleted value is sent as "something was here", without its content, together with the edits that
  waited; the count of unacknowledged changes is brought in line with what was sent. The same holds for a whole state sent after a reconnect.
- The server's limits stay as they are: no larger message, no other rate.

## Alternatives considered
- **A larger `MAX_PAYLOAD`**: every socket may then make the server hold that much at once.
- **Refusing the paste**: the size of the edit is known only once it is in the document, and nearly all large pastes can be sent.
- **Uploading the value as a file for the person**: it can be in any property of any block, also of a plugin's.

## References
- apps/web/src/lib/splitUpdate.ts, ackCount.ts, collabSocket.ts; apps/server/src/ackCount.test.ts
