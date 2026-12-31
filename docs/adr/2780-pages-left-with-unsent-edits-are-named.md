# 2780. Pages left with unsent edits are named while online

- Status: Accepted
- Date: 2026-12-25
- Amends: 2204 (when the line above the page shows)
- Amended by: ADR 3044 (the pages go up without being opened)

## Context
A device copy uploads only while its page is open (KNOWN-ISSUES OFFLINE-7). Somebody who edited three pages without a connection and
closed the app was told nothing the next day: the line above the page showed the count only while offline, so it went away at the very
moment the upload became possible. The count was left in Settings.

## Decision
- While online, the line says how many pages have edits only on this device and links to the three edited last. Opening one uploads it,
  as before, and the next one takes its place.
- A page open in this tab is not counted: its editor is sending it.
- An edit written in the last 10 s is not counted yet and is looked at again 10 s later. Another tab may be sending it, and a page that
  was just left is still finishing its upload (ADR 1926).
- The count is read again when a page closes (after its last write), when the tab comes back into view and at sign-in. Nothing polls.
- While offline the line is as it was: links could not upload anything.
- A page that has loaded keeps its editor when the line drops, also on its first visit on this device. It used to give way to "never
  opened on this device" the moment the connection was lost, in the middle of a sentence.

## Consequences
- An app closed between the server's acknowledgement and the write that clears the mark names a page that is already uploaded. Opening
  it clears the mark.

## Alternatives considered
- **Uploading without opening**: the right end state, and it must pass the same sync gate as an open page (ADR 2201: restored, trashed,
  read-only, older app). Left for its own change; this line stays useful for pages the gate stops.
