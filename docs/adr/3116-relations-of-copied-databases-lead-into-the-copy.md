# 3116. Relations between copied databases lead into the copy

- Status: Accepted (replaces a consequence of [0300](0300-relation-values-in-row-props.md) and the note on copies in 2144)
- Date: 2026-12-27

## Context
Duplicating a database copied its properties and cells as they were. A relation to itself or to another database of the same copied folder
went on pointing at the original: the copy had no sub-items, its links showed the original's rows, and a two-way pair was worse than wrong:
a link set in the copy was written into the original's rows, and deleting the property in the copy took the original's pair apart.

## Decision
`copyRelations.ts`, used by `POST /pages/:id/duplicate`, with the map from each copied page to its copy:
- **Target copied too** (itself, or another database of the copied tree): the property names the copy, each linked row becomes its copy, and
  filters of a view on such a link as well. Property ids are the same in the copy, so both halves of a pair find each other.
- **A linked row that was not copied goes from the cell**: it is in the trash. A row the person may not see does not get this far, such a copy
  is refused (`PARTIAL_TREE`, `AI_PARTIAL_TREE`), and links to rows outside of the target were never shown.
- **Target outside**: the property and its links stay, but one-way. The other half of the pair belongs to the original.
- Nothing is written to the original or to databases outside. Limits, AI levels and the checks of who may copy are as they were.

## Alternatives considered
- **A new pair in the database outside**: adds a property to a database the person did not copy, and may not be allowed to change.
- **Asking the person which one is meant**: a copied project is meant to stand by itself; what is outside is clear as well.

## Consequences
- Copies made before stay as they are.
- Links in page text, and database blocks in copied pages, still lead to the originals.
- One row copied by itself keeps its links, as before; the other side of a two-way link does not name the copy.

## References
- apps/server/src/copyRelations.ts, copyRelations.db.test.ts, routes/pages.ts; the same for templates: templates/structure.ts
