# 2652. Threads whose paragraph was deleted say so

- Status: Accepted
- Date: 2026-12-25

## Context
A thread keeps the id of the block it was written on. When the block is deleted, the panel showed "Block", a jump did nothing or left the
reader at the top of the page, and the Threads view said nothing. Agents already see `§(detached)` in `list_comments`.

## Decision
- **In the page** the answer comes from the open document, in one pass over it after changes (300 ms, `lib/blockLookup.ts`). It is given
  only after the body arrived from the server in full: a page that is loading, offline before its first sync or too new for this app says
  nothing. A jump to a deleted paragraph shows a notice and moves nothing.
- **In the Threads view** `GET /threads` adds `anchorGone`. The server looks for the block id in the bytes of the stored state
  (`threadAnchors.ts`). Block ids are attribute values, which both Yjs encodings write as plain UTF-8, and a deleted block is
  garbage-collected from the state. The answer is remembered per page version (`xmin`), so a poll without changes reads no state.
- A thread newer than the stored body is not judged: its block may still be on the way.
- Nothing is written. Undo or a restored version brings the block back under its id, and the notice goes.

## Consequences
- The Threads view follows an edit after the store (2 to 10 s) and its next fetch, the panel at once.
- If the id of a deleted block still stands somewhere else in the same page (a link that names the block, say), the list does not notice.
  The panel does.
- Cost: see PERFORMANCE.md, Regressions.

## Alternatives considered
- **Decoding the document**: right in every case, 100 documents for one list.
- **A column kept by the indexer**: a migration and one more derived value for a notice.
- **Moving the thread to a neighbour block**: guesses what the comment was about.
