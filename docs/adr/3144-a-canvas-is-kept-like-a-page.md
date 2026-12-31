# 3144. A canvas is kept on the device like a page

- Status: Accepted
- Date: 2026-12-27
- Amended by: 3146 (edits that waited are not merged blindly)
- Amends: 2200 (what is kept), 3110 and 3111 (the canvas kept no copy)

## Context
A canvas is a Yjs document on the same socket as a page and its edits reach the database just as late (2 to 10 s). It kept no copy on the
device, so a killed server and a closed tab lost the last cards. The reason written down was scope: ADR 2200 left the canvas out "in v1", as it
did ink and comments. Two things in the code had followed from that: the sync check answered 404 for a canvas, and recovery knew paragraphs only.
Nothing in the copy itself is about paragraphs. It keeps updates of a document.

## Decision
- **One hook opens both** (`lib/useCollabDoc.ts`): the copy, the sync gate, the socket and the question whether the server has stored it, moved out of
  `CollabEditor.tsx` unchanged. The canvas has no copy code of its own, so the rules are the same: only what is stored is dropped, a person who
  turned copies off keeps nothing, sign-out and lost access delete it, a restored, locked or trashed page goes to recovery.
- **The sync check answers for canvases**, with the visibility rules it had.
- **A canvas can be edited once its copy is read**, a moment after it opens. Before that a change would not be kept.
- **Moving a card writes nothing until it is let go.** That was so already (ADR 2710): the way there goes through awareness. The drop is one change of
  the document, and the copy batches changes as it does letters. A drag of 2 s with 100 steps wrote to the device 0 times, the drop once.
- **What waits for a pause goes in when the tab goes.** Words on a card enter the document 300 ms after the last letter, a card pushed with the
  arrow keys 400 ms after the last step. When the tab is hidden, when the page is left, and on `pagehide` they go in at once, before the copies
  write what they hold. Somebody who types without a pause no longer holds everything back: the words go in once a second, and are still one step for undo.
- **Nothing is written for an account that has left.** The gate can answer after a sign-out in the same tab. What it found was then kept in the store of
  whoever had signed in since. It is dropped now, for pages too.

## Consequences
- A tab that ends in the same moment as the last letters still loses them: up to 0.7 s, or 1.4 s in the middle of typing without a pause. The write that
  begins on `pagehide` may be cut off by the browser, as with a page.
- With offline copies on, a canvas that was opened can be opened and edited without a connection. It counts towards the limit of 200 pages.
- A canvas app of before has no copy and never asks for the check. A new one on a server of before would be told 404 about a canvas with unsent edits,
  and drop them: relevant only to a tab that stays open while the server goes back to an older version.
- Pictures dropped on a canvas become cards after their upload; one that was still going up is not kept.

## Alternatives considered
- **A copy of the canvas in its own hook**: 150 lines a second time, and the next fix goes into one of them.
- **Storing canvases at every change on the server**: they are small, but it would be a second rule for when something is stored.

## References
- apps/web/src/lib/useCollabDoc.ts, components/useReopen.tsx, components/canvas/useCanvasDoc.ts, useBeforeHide.ts; apps/server/src/routes/offlineSync.ts
- apps/server/src/crashKeeps.db.test.ts ("canvas: …", a real server, killed)
