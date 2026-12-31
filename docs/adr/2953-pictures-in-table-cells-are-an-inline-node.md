# 2953. Pictures in table cells are an inline node

- Status: Accepted (replaces the links of [2852](2852-images-in-table-cells-sync-as-marked-links.md) for new writes)
- Date: 2026-12-27

## Context
A cell of a body table is a `tableParagraph` with inline content, so BlockNote's image block has no place in it. A picture
pasted into a cell became a block below the table, and an image in a cell of imported Markdown or pasted HTML was dropped.

## Decision
- **Node**: `inlineImage`, an inline atom with `url` and `name`, built on both sides from `packages/shared/src/inlineImage.ts`
  like `mention` and `inlineMath`. BlockNote itself is not changed. There is no width: the picture is as wide as its cell
  allows, and the column decides (`contain: inline-size`, so a large picture does not widen its column).
- **Older tabs**: `DOC_SCHEMA_VERSION` is 3 and `NODE_SCHEMA` lists the node
  ([2425](2425-older-clients-are-read-only-on-pages-with-newer-nodes.md)). A tab of 0.33 or older is read-only on a page that
  has such a picture, from the start or from the moment one arrives, and says that a reload is needed.
- **Into the cell** (`lib/cellImages.ts`): a paste or a drop whose files are all images, and the image item of the slash menu,
  which opens the file dialog there. Image blocks copied in Inkling go in with their address. Text that brings a picture of
  itself (a range copied in Excel) stays text. Other files, and places outside a table, are BlockNote's as before.
- **While uploading** only the person who added the picture sees a note at the place. The document gets the node when the
  file is stored, as one undo step. A failure is a toast that offers to try again.
- **Markdown** is `![name](address)` in the cell, in every notation. A parse rule asked before the image block's turns `<img>`
  in a cell into the node, so imports, agent writes, vault sync and pasted HTML share one path. The same rule takes an own
  file (`/files/<id>`) in the middle of a text line, which the parser used to drop: a picture cut from a cell and pasted into
  a paragraph survives an agent's rewrite. An image alone in its line stays an image block.
- **Files**: `visitAssetBlocks` visits these pictures as well, so export with files, import, the gate and addresses of public
  pages and the Notion import treat them like image blocks. Use of a file is read from the Yjs state (ADR 2606), which finds them.
- **Addresses**: http(s) and paths are stored, http(s), `/files/<id>` and its public form are loaded. `javascript:`, `data:`,
  `//host` and addresses with a password are neither.

## Alternatives considered
- **Blocks inside cells** (`tableContent` with block content): a different table for every client, the Markdown writer and patch_section.
- **An empty node during the upload**, as BlockNote does with image blocks: a closed tab leaves an empty picture for everyone,
  and undo goes back to it.
- **Showing the marked links of 2852 as pictures**: a link the reader sees as a picture but edits as a link.

## Consequences
- The first picture in a table makes the page read-only in tabs that were not reloaded after the update.
- Links that 2852 wrote stay links until their note is changed and synced again. Both forms are written as the same image.
- An image in a cell that is itself a link keeps the picture; its link follows as text in vault sync and is dropped elsewhere.
- Notion tables hold no images: the export writes the file name and says so.

## References
- `packages/shared/src/inlineImage.ts`, `apps/web/src/lib/cellImages.ts`, `apps/web/src/components/blocks/InlineImage.ts`, `apps/server/src/md/serverSchema.ts`
- Tests: `md/inlineImage.test.ts`, `docSchemaGuard.db.test.ts`, `lib/cellImages.test.ts`
