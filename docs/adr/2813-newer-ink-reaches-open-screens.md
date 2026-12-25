# 2813. Newer ink reaches open screens

- Status: Accepted
- Date: 2026-12-25

## Context
Ink was read once when pen mode opened. Two screens with the pen on (a tablet and a computer, or two members)
did not see each other's strokes until one of them left pen mode and came back, and a page with PDFs asked every
60 s whether somebody had drawn on it. "The server does not announce ink changes" was the stated reason; since
0.25 it announces suggestions and claims (ADR 2557).

## Decision
- A committed `PUT /pages/:id/ink` sends `{"t":"ink","v":"<updatedAt>"}` on the page's collab document. The
  version's time is all it carries; the strokes come from `GET /pages/:id/ink`, whose access check decides. Page
  guests cannot read ink, so they are left out of the broadcast: the notice itself would say that there is ink.
- The tab that made the save compares `v` with the answer it got and reads nothing. Others read once, 150 ms
  after the last notice.
- An open ink layer takes the newer version when the pen is up and no save of its own is on its way. It uses
  the merge of a 412 (ADR 0815): their new strokes are added, what they erased goes, and what was drawn or erased
  here and is not saved yet stays. Undo does not add a stroke that came back from the other side a second time.
- The pause before a save goes from 1,200 ms to 500 ms, because it is most of the way to the other screen.
  Above 1,000 strokes it stays 1,200 ms, since a save sends the whole list.
- The 60 s read of PDF pages stays, for a closed socket.

## Alternatives
- Strokes in the notice: a second read path with its own access rules, and up to 8 MB per message.
- Ink in the collaborative document: every stroke in the history of the page body, for good.
- The point being drawn, live: the other screen shows finished strokes only.

## Consequences
- Two browsers with the pen on, one stroke at a time, seven strokes: from pen up to the other screen 704, 687,
  1,194, 823, 704, 840 and 1,145 ms, median 823 ms, on a busy server. Before, a stroke was not there after 15 s.
- About twice as many saves while somebody writes with short pauses.
- While somebody writes without a pause of half a second, nothing is saved, so nothing is shown elsewhere.
- One server process only, like the other notices.
- Tests: `inkNotice.db.test.ts`, `lib/inkSync.test.ts` (web).
