# 2936. A revert shows the text it takes away, and asks before it takes someone else's

- Status: Accepted
- Date: 2026-12-25

## Context
Until 0.29.1 a row of the change log could hold what a person typed next to an agent's write, under the agent's name (ADR 2935). Such rows stay in the
log for 30 days, and reverting one takes the person's text along. The preview said how many changes it would revert, not which text would go.

A row that is right can do the same. Moving a paragraph to another section is two rows: one section lost it, the other gained it. When only the second is
reverted, alone or because a later edit overlaps the first, the paragraph is gone, whoever wrote it. In a test that moved paragraphs around, reverting one
of an agent's changes lost a person's words on 5 of 40 pages, and nothing said so.

The same happens inside one row: the agent changes the first line of a section and moves a person's paragraph from below it further down; then someone
edits that first line. Putting the paragraph back overlaps the edit and stays undone, taking it out does not and was done. And between the preview and the
button the text can change, so the button did something that nobody had seen.

## Decision
- **The preview has the texts** (`texts: [{ now, then }]` of each change): what goes and what comes back, with the words marked, folded when long.
- **`page_changes.single_author`** says that everything in the row is its actor's. The code that tells authors apart sets it when it writes the row; the
  column is false for every row that is there when it is added, and for what an older version or a restored backup brings. Nobody has to know when which
  version ran. A row that later edits are merged into keeps a false.
- **`caution`** of a change: `authors` when the row does not say so, `moved` when its revert takes out of the page a line that a change which stays had
  taken from another place of it (`revertMoves.ts`: the same line; or most of the words of either line, or three words, with one that is found nowhere else).
- **`maybe_moved`**: a change that stays is too large for the log to have its text (16 KB for a section). What it took away is not known, so every change of
  the page that would take a line out gets this caution. It can be a false alarm on pages with very large sections; the other way round a paragraph is lost.
- **Of many changes, those with a caution are left out** (`left_out`), with the text they would take. The person ticks the ones to revert after all, and the
  preview is made anew. Leaving one out can make another one the lone side of a move, so this is repeated until nothing changes.
- **A move inside a section is undone whole or not at all** (`loneHalves`): when one end of moved text stays, the other end stays too, as a conflict with
  the reason `other_half`. Otherwise the text would be gone, or there twice. One word is enough here: the change itself says that it took the word from
  one place and put it into the other.
- **The run is held to its preview**: a preview has a mark (`plan`: a hash of the changes, their outcomes, warnings and texts), the dialog sends it back as
  `expect`. The server plans again, and when the mark is another one it writes nothing and answers with the new preview, which the dialog shows with a
  line that the text changed. An edit that changes nothing about the revert does not stop it. The mark is optional: a program that reverts without a
  preview has not agreed to a text, and its answer says what was left out.
- A change that was asked for by its number is reverted as before; its preview has the text and the caution.

## Alternatives considered
- **A date in the settings from which rows are right**: the time of an update is not known for sure, and an older version can run again after it.
- **Never reverting such rows**: most of them are the agent's alone.
- **Putting the text back where it came from**: the row does not say where, and something else may stand there.

## Trade-offs
- With `expect` a page is planned twice.
- A workspace is written page by page. A page that changes while the ones before it are written is left alone and reported; the others stay reverted.
- Rows that 0.29.1 wrote are right but do not say so: they count as older ones until they leave the log.
- The search for moved text can warn of a line that the agent wrote itself and moved later. It errs on that side.
- A program that calls `POST /pages/:id/revert` or `/workspaces/:id/revert` with `via` gets fewer changes reverted than before, and finds them as
  `left_out`; it can name them in `include`.

## Consequences
- Migration 0074 adds the column with a constant default (no rewrite of the table).
- Tests: `mcpTools/revert.db.test.ts`, `revertMoves.test.ts`, `components/RevertDialog.test.ts`, `lib/revertText.test.ts`.
