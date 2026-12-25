# 2710. Canvas cards move live through awareness; the document is written when the hand lets go

- Status: Accepted
- Date: 2026-12-25
- Uses: 0702 (one socket per tab), 2541 and 2552 (awareness caps)

## Context
While someone dragged a card, other people saw nothing until it was dropped. Three moves were not stored at all: of several
cards dragged together only the one under the pointer was written, a resize from a top or left edge lost the new position,
and arrow keys moved cards on that screen only. The canvas had no undo.

## Decision
- **During the move** the boxes travel in the awareness field `canvasMove` (`components/canvas/liveMoves.ts`), at most 20 times
  a second. Other screens ease the card toward the newest box on every frame and show the holder's name and colour
  (`useLiveMoves.ts`). `prefers-reduced-motion` jumps instead of easing.
- **At the end** every card that moved is written in one transaction, then the field is cleared, so nobody sees the old
  place in between. Arrow keys count as one move until they rest for 400 ms.
- **Many cards** (more than 8 that move alike) go as a group: one bit per card in the sorted id list, a check value of that
  list, and the place of the first marked card. 400 cards are 267 bytes on the wire, so the rate does not drop. A screen
  whose card list differs draws nothing until it is the same. Cards that do not move alike are sent as a list of at most 8 KB;
  the rest arrive with the write. The sender keeps to 10 KB a second after 48 KB, inside the server's 16 KB after 128 KB.
- **A holder who is gone**: closing the tab removes the state at once. A held card is repeated every 2 s, and one not heard of
  for 5 s is dropped, because a cut line closes no socket for up to a minute. The card glides back to the document's place.
- **Read-only connections** cannot move anything: the server removes `canvasMove` from the states they bring in
  (`collabAwareness.ts`). The client checks every number, id and colour it reads.
- **Undo** (⌘Z, ⇧⌘Z, Ctrl+Y) covers this person's own edits only (`canvasUndo.ts`, a `Y.UndoManager` on the local origin). One
  gesture is one step, whatever number of cards. The history is capped as in the editor (ADR 0701).

## Alternatives
- Writing positions to the document during the drag: every frame would be stored, versioned and undone one by one.
- Stateless messages: the server refuses them from clients (0.25.4), and they do not vanish with their sender.
- Locking a held card: two people rarely take the same one. On other screens the lower client id is drawn, the last drop is kept.

## Measured
Two headless Chromium windows on one Mac, app and Postgres on the same machine (network delay comes on top), 1.5 s drag, same
script on both builds:

| | before | after |
|---|---|---|
| positions the other screen drew during the drag | 1 | 99 |
| delay behind the dragging screen, median / p95 | until the drop | 69 / 78 ms |
| messages per second, one card | 0 | 19 (3.9 KB/s) |
| messages per second, 400 cards | 0 | 17 (4.5 KB/s), socket kept |
| document writes during / after | 0 / 1 | 0 / 1 |
| back in place after the holder's tab closes / line is cut | | 0.26 s / 5.3 s |

## Consequences
- An older app shows moves only at the drop, as before, and its own moves arrive without the live part; the card then glides.
- Undo skips a card that somebody else changed after the edit (each card is one value in the document).
