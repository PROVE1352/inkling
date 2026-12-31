# 3170. A part of a card changed at the same moment is put back by its author

- Status: Accepted
- Date: 2026-12-31
- Amends: 3146 (what two people with a connection do to one card)

## Context
A card is one value in a Y.Map. Of two values written apart Yjs keeps one and drops the other whole. ADR 3146 settles that for edits that waited
without a connection and left the live case open: "the last one wins, and both see it". It is not rare. While somebody types, the words are written
once a second; a card dropped by somebody else within the time a message takes went back to where it was in 5 of 12 tries, on both screens, and the
last words can go the same way.

## Decision
- **Whoever wrote the dropped value puts it back** (`keepParts.ts`), by the parts of ADR 3146: place, size, colour, words. It is written into the value
  that stayed, and only the parts the other person did not touch. Nothing about the stored form changes.
- **Yjs says who had seen what.** An entry of a map names the entry it was put over. A value put over mine, or over something that stands on mine, was
  written by somebody who had it on the screen: they moved the card back, and it stays there. Only a value that does not stand on mine dropped it unseen.
  No clocks, no time limit.
- **Not touched** means that the part is as it was on my screen some time before I changed it (the last 40 values of a card are remembered while the
  canvas is open). A part both changed stays as Yjs has it, as before.
- **It comes to rest.** What is put back stands on the value that dropped it, so nobody has a reason to answer it. With n people each round has one
  value fewer that was dropped.
- **No undo step, and nothing while the canvas is read-only here.** A lock in between also makes the tab forget what it would have put back.
- **A deleted card stays deleted.** A part can be on its way back into a card that somebody deletes at that moment. The one who deleted it sees an entry whose author
  had lost one before, with the words unchanged, and deletes it again. Any other entry over a deleted card may be somebody's undo, and is left.
- Lines are left out. Their colour is the only thing on them that can be changed.

## Consequences
- The tab that made the change has to be there when the other one arrives. Closed or left within that moment, the change is dropped as before.
- A tab of 0.40 does not put its own changes back. Beside newer ones nothing else is different: everybody ends with the same card.
- Somebody without the device copies keeps the parts of a card too, if the tab stays open until the connection is back.
- A card moved in the same moment in which somebody deletes it still comes back, at its new place and without its lines.
- Undo skips a card whose part was put back, as it skips one that somebody else changed.

## Alternatives considered
- **A Y.Map per card**: as in ADR 3146, every canvas converted, and open tabs of before write the old form.
- **The server puts the parts together**: it would have to keep the values Yjs lets go, and write into documents people have open.
- **The one whose value stayed puts the other's parts in**: the server has often let go of the dropped value before it passes it on.
- **Comparing with the time of the change**: a slow line looks like somebody who moved the card back.

## References
- apps/web/src/components/canvas/keepParts.ts, keepParts.test.ts, CanvasView.tsx, canvasUndo.ts; apps/web/src/lib/offline/reviveCanvas.ts
