# 3112. Pen strokes are kept as changes until the server has them

- Status: Accepted
- Date: 2026-12-27
- Amends: 3007 (strokes without an answer were kept in the tab only)

## Context
The ink layer saves half a second after a stroke. A reload, a closed tab or a server that is away lost what had no answer yet. The ink of a page is one
list and a save replaces it, so putting the list of an hour ago back would undo what others drew and erased since.

## Decision
- Each open layer keeps a record of what it did since the version it is based on: strokes added, ids of strokes erased (`lib/offline/inkJournal.ts`).
  Written 0.1 s after a stroke and when the tab goes, deleted when the save is answered. It lives among the snapshots of the offline store, under the
  rules of ADR 2203 and 3111.
- The next start reads the page's ink, puts the changes on it and saves on that version; a conflict takes the list it came with and tries again. An open
  layer of the page then reads the new list.
- A save may have been done without an answer. The record notes for each stroke the first save that carried it as it is now, drawn or erased: a stroke
  erased or taken back after a save has gone out is a new change. If a stroke first drawn here is on the page, the save it went out with was done. What
  that save carried and is different now was changed by somebody since, and stays so.
- A record belongs to its tab while the tab lives (a Web Lock; without https, where there are none, for 15 s after its last write).
- 404 or no access: the record is deleted. Locked or full: kept, tried at each start, for 30 days.

## Consequences
- If all strokes of a save without an answer were erased by somebody before the tab's next start, nothing shows that it was done, and they come back.
- The ink over a PDF's pages is not part of this.

## References
- apps/web/src/lib/offline/inkJournal.ts, components/ink/InkLayer.tsx; inkJournal.test.ts, inkAnswers.test.ts
