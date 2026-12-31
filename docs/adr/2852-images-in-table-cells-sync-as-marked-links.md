# 2852. Images in table cells sync as marked links

- Status: Superseded in part by [2953](2953-pictures-in-table-cells-are-an-inline-node.md) (a cell holds the picture itself; the mark is left for videos and for pages written before)
- Date: 2026-12-25

## Context
A table cell of the editor holds text and links, no image. An uploaded note with `| ![shot](a.png) |` lost
the picture in the page, and the note was then rewritten without it (KNOWN-ISSUES VSYNC-3).

## Decision
- On the way in, an image in a table row becomes a link with the image's address plus the fragment
  `#inkling-image`; its text is the alt text (`image` when empty). In Inkling the cell shows a link that
  opens the picture. An image that is itself a link becomes two links.
- On the way out, a link with that fragment is written as the image again, so the note keeps it.
- Rows count as a table when a delimiter row follows the header (also inside quotes and without outer
  pipes). A single line that starts with `|` is a paragraph, and its images move below it (ADR 2168).
- Link addresses read from a note lose the backslashes the Markdown writer puts before parentheses.
  Before, `…/Note_(music)` collected more of them with every upload and stopped working.

## Alternatives considered
- **Move the image below the table**: shown in Inkling, but no longer in its row.
- **Any link to an image file in a cell is an image**: `[see](a.png)` would come back as `![see](a.png)`.
- **Images in the editor's cells**: a new inline node in both editor schemas and every client.

## Consequences
- Other Markdown views of the page (export, MCP) show the link with the fragment. Browsers do not send it.
- The number of columns and the padding of the table stay; `<my pic.png>` is written `my%20pic.png`.

## References
- apps/server/src/md/syncMd.ts (`hoistInlineImages`, `cellImagesToLinks`, `markedLinksToImages`, `unescapeLinkTargets`)
