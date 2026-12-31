# 2904. Open screens hear of a vote over the inbox channel

- Status: Accepted
- Date: 2026-12-25
- Relates to: 0752 (conditional GET), 2782 (marker of what is not an edit), 2557 (page notices)

## Context
A database page has no collaboration document. Its screens ask every 15 s, too slow for people who vote together.

## Decision
- After the commit a marker of the database moves (`bumpVoteEpoch`), so the next conditional GET of it answers with the new count. The page
  list, other databases and `updated_at` stay as they are.
- The server remembers for 45 s (seven minutes since [3183](3183-an-open-database-is-told-that-it-changed.md)) who asked for a database or one of its rows, and sends those people `{t:'votes', id}` on their own `inbox:`
  channel, at most twice a second per database; with more than 500 rows less often, 1 ms a row up to 5 s, since every message makes
  every open screen read all rows again. The message has no name, row or count; the id is that of a database they were just
  shown, and whoever can no longer see the database is left out. The screen reads the database again through the same guarded route.
- The person's own press shows at once, is not read again by itself, and is undone with a message when the server refuses it.

## Consequences
- One process, like the other notices. With a closed socket, or in a second process, the 15 s poll remains.

## Alternatives considered
- **Asking every 2 s while a vote is open**: ten times the requests for the hours in which nobody votes.
- **A collaboration document per database page**: a document to load, store and index for one kind of message.
