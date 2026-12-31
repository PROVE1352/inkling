# 2823. An undo never overwrites what came after

- Status: Accepted
- Date: 2026-12-25

## Context
Between an agent's change and the undo a person may have corrected some of the cells. Writing the old values back would delete that work without a word.

## Decision
- An undo is **one transaction** over the rows of one call, or over one row or some cells of it. The rows are locked, then each cell is looked at: it goes back only
  if it **still holds what the call wrote and no other call has written it since**. The value alone does not tell: somebody may have set the same one again on purpose.
  A later change that was itself undone does not count, so undoing step by step works in any order that leaves nobody's word out. Changes on their way to the
  history count as well. Anything else stays and is named in the answer with the reason (`changed`, `property_deleted`, `type_changed`, `value_gone`,
  `too_large`, `locked`, `has_subpages`).
- **A row the call made goes to the trash**, unless somebody else changed a cell, wrote, drew or commented in it, or put pages under it. Text is stored and its author
  settled first; what cannot be settled counts as somebody else's. **A row it trashed comes back**, unless somebody else trashed it again since.
- The rules of a normal write hold: edit lock, AI level (2760), agent policy (2610, 2765), write gate, members only in person cells, two-way links on both sides, no
  loop of sub-items, page sections (2768). A row that does not allow it is left and named; the others go back.
- **People** undo any call on rows they may edit. **A connection** undoes only what this connection did, by its key and not by its name; `"last"` is its newest call that
  still has something to undo, and called again the one before it. From a call whose cells cannot go back it does not pass on to one that made, trashed or restored
  whole rows: that one is undone by its id.
- **A row an AI added and an automation then filled in is not trashed by that AI's undo**: another writer has worked on it. That is the safe side; a person can trash it, or undo the
  automation's run first.
- The undo is in the history and can be undone. It **starts no automation** and **sends no assignment notice**: taking back 200 cells must not run 200 rules.
- **No new MCP tool.** `list_versions` and `restore_version` take a database or a row. The tool list grows by about 80 tokens; two tools would cost about 400 in every session.
  `inklingctl history` and `inklingctl undo` use them.

- On the screen, a row's history opens from the page's **⋯** menu and a database's from its own ⋯ menu. **Nothing is added over the text of a row**: handwriting is stored by its
  distance from the top of the column (1511), so a line under the properties would move every stroke already written away from its words.

## Alternatives considered
- **A line or a button under the properties** (built first): 24 to 28px more over the text, and no place at all on a row without properties.
- **A button laid over the corner of the properties**: takes no height, but its 44px on a phone cover the first value.
- **All or nothing when a cell was changed since**: one corrected cell would keep 199 wrong ones.
- **"Overwrite anyway"**: the person sees both values in the history and can type the old one. Without the button nobody presses it by mistake.
- **A row version instead of cell values**: any other change in the row would block the undo.

## Next
Cells as suggestions (a connection proposes, a person accepts) can be built on these lines: a proposed `cells` that is written only when somebody accepts it,
with the same comparison. Not part of this decision.

## References
- apps/server/src/rowHistory/undo.ts, apps/server/src/mcpTools/rowHistoryTools.ts, apps/web/src/components/collection/RowHistoryModal.tsx
- 1624, 2182, 2610, 2643
