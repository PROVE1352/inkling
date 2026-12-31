# 3145. Kept cards go back into their canvas by their id

- Status: Accepted
- Date: 2026-12-27
- Amended by: 3146 (the parts of a card are compared with what they were)
- Amends: 3044 (recovery items come back at one press)

## Context
Edits that may not be merged become a recovery item (ADR 2201), and "Bring all back" puts paragraphs into their page by their block id. A canvas has no
paragraphs: its state read as a page is empty, and the new private page made of it would have been a blank document.

## Decision
- An item is a canvas if its state holds cards or lines. The item itself does not say; older items are pages.
- **A card is one value under its id.** The entry that counts names the client that wrote it, and the item says what the card was before. A card goes
  back by itself if it is new or nobody touched it since. If somebody did, its place, size, colour and words are looked at one by one: what only one
  side changed is taken from there. Words both changed are asked about like a paragraph, also when the card is gone; "both" puts mine beside the
  other one. A place, size or colour both changed stays as it is on the page, without a question.
- A line goes back if both of its cards are there.
- Where the canvas cannot be edited any more, the state becomes a new private **canvas**. New pages without a connection (ADR 3041) take that kind for this
  only; the menus still make documents and folders.
- The preview in the settings shows the words on the cards.

## Consequences
- An app of before that finds such an item in its storage would make an empty document of it. That needs a return to an older version on the same device.

## Alternatives considered
- **Merging the whole state**: it brings back the cards the restore took away, also those of others.
- **Drawing the canvas in the preview**: the canvas view needs a live page around it; the words are what one looks for.

## References
- apps/web/src/lib/offline/reviveCanvas.ts, recovery.ts, newPages.ts, outbox.ts, RecoveryPreview.tsx; reviveCanvas.test.ts
