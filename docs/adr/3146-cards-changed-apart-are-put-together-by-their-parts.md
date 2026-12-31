# 3146. Cards changed apart are put together by their parts

- Status: Accepted
- Date: 2026-12-27
- Amended by: 3170 (two people on one card at the same moment)
- Amends: 2201 (what the gate does before a merge), 3144, 3145

## Context
Letters of two people merge in Yjs; a card does not. It is one value, and of two written apart the one with the higher client number stays, a random
choice. Somebody moved a card without a connection while another person wrote new words on it: in 3 of 8 canvases the old words came back.
A card that had been deleted meanwhile came back with a move in 8 of 8, and a line to a deleted card stayed. Nobody was told, and a canvas has no
older version to restore. An open tab whose line dropped always did this; with copies on the device (ADR 3144) it could happen days later.

## Decision
- **The gate settles it before the merge.** If a canvas has edits that wait here, `sync-check?state=1` brings the server's document along. The changed
  cards are compared, and what they are to be is written on top of both sides in one transaction. The merge that follows has nothing to choose.
  Every way back goes through the gate, so this is one place for three cases: opened again, uploaded in the background, and a tab that was open all along.
- **The device keeps what a card was** before the edits that wait (`base`, in the record of the copy, and in recovery items). Yjs forgets an overwritten value
  at the end of the transaction. It is read right before that, and it goes when the edit is stored.
- **By parts**: place, size, colour, words. A part that one side changed comes from there. Of a place, size or colour both changed, the server's
  stays. Deleted there and only moved here: deleted. Deleted here and written on there: it stays. A line needs both of its cards.
- **Words both changed are a question.** Theirs stay on the canvas, mine go into the recovery list as a small canvas of their own (`both`), and the
  banner offers them. If the device cannot keep them, my card is put next to theirs.
- Nothing is written where a plain merge gives the same: alone on a canvas, or on different cards.

## Consequences
- A canvas with waiting edits downloads its document once more for each connection until they are stored.
- Not covered: two people on one card at the same moment with a connection (the last one wins, as before, and both see it); a person who turned copies
  off, whose open tab has no gate; somebody who still has the card open for writing when the question comes up, whose next letter writes their
  words over the others' on the canvas. A server of before sends no document, and the merge is the plain one.
- Undo skips a card that was settled this way, as it skips one that somebody else changed.

## Alternatives considered
- **A Y.Map per card**: parts merge by themselves, also live. It changes the stored form: every canvas has to be converted, and an open tab
  of before writes the old one. Deleted cards would still come back empty or not at all. Worth it once cards get more parts.
- **Keeping all waiting edits as a recovery item and bringing them back from there**: no new code in the gate, but the canvas would be opened anew under
  the hands of everybody whose line dropped, also alone.
- **Comparing state vectors to see whether anybody else worked here**: a deletion does not show in them.

## References
- apps/web/src/lib/offline/reviveCanvas.ts (`planCanvas`, `rebase`), gate.ts, pageCopy.ts (`base`); apps/server/src/routes/offlineSync.ts
- reviveCanvas.test.ts; apps/server/src/crashKeeps.db.test.ts ("canvas: moved here, …")
