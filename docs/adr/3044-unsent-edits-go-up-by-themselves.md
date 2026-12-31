# 3044. Unsent edits go up by themselves; kept ones come back at one press

- Status: Accepted
- Date: 2026-12-25
- Amends: 2780 (the line named the pages to open), 2201 (recovery items could only be copied by hand)

## Context
A device copy was uploaded only while its page was open, so after an hour without a connection each edited page had to be opened once
(ADR 2780 left the upload for its own change). What the gate had kept as a recovery item could be read, and had to be copied paragraph by
paragraph.

## Decision
- **Upload without opening** (`lib/offline/upload.ts`): the same copy, gate and socket as the editor, without the editor, two pages at a
  time. The gate decides as before, so restored, trashed, read-only and outdated pages still become recovery items. The line above the page
  names the pages while they wait.
- The shared socket tries again at once when the network or the tab comes back. Its pause between attempts grows to 30 s.
- **"Bring all back"** takes every recovery item in turn. Items now carry the Yjs clients whose edits were never sent, and every letter in
  the document knows its client, so what this person wrote can be told from what the page had. Paragraphs are compared by block id:
  - a new paragraph goes back beside the neighbour above it that is still there, else to the end;
  - a paragraph that only got additions, and that the page still has as it was, takes them. "As it was" is everything in it: letters,
    formatting, links, mentions, rows;
  - a paragraph both sides changed, or one changed here that the page no longer has, is **asked about**: mine, the page's, or both (the
    default). Nothing else is asked;
  - what was deleted here is not deleted now, and what the page lost does not come back. Edits that did arrive before (the page's
    state vector has them) count as the page's, not as this person's: a paragraph of theirs that somebody took out stays out.
- If the page is in the trash, not editable, gone, or the item is older than this change, the item becomes a page in the private section.
  Its key comes from the item (ADR 3040).
- Pressing twice adds nothing: the block ids and the key are the same.

## Consequences
- An offline deletion inside a kept item is lost: the paragraph stays on the page. The other way round a restored page would lose text again.
- Formatting changed on both sides counts as a change of the paragraph.

## Alternatives considered
- **Merging the item's document into the page**: brings back what a restore removed, the reason items exist (ADR 2201).
- **Three-way text merge with the version before**: the device does not have that version, and the client ids answer the question exactly.

## References
- apps/web/src/lib/offline/revive.ts, recovery.ts, RecoveryDialog.tsx, revive.test.ts
