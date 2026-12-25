# 2644. Lists and answers say what is new

- Status: Accepted
- Date: 2026-12-24
- Amends: 1541 and 1944 (compact lists), 1525 (JSON note), 1523 (structure tools)

## Context
`list_pages` was 7.6% of the characters agents received (ADR 2640): without `depth` it printed up to 500 lines. Write answers
repeated their arguments. The tool list stood at 13,489 of 13,500 tokens.

## Decision
- **list_pages** without `depth` (compact) prints the deepest level that fits 100 lines. A small workspace is whole, as
  before; a big one shows its upper levels with `(+N)` children, and a last line says how many pages are not shown and how
  to open them. An asked `depth` lists up to 500 lines as before; `lines` and `json` are unchanged. The explanation of
  folded lines is printed only where there are folded lines. Counts cover visible pages only, as the tree does.
- **Answers**: `create_collection` does not repeat the properties sent, `update_fields` lists only those that are different now
  and the total, `update_row` its short id and new version; the note on JSON answers is one short phrase.
- **list_workspaces(members=true)** lists the people of one workspace as `Name (role)`, through the member list route (guests
  and connections out of range are refused there). No email addresses; people who share a name come with their id.
- **Tool list**: descriptions that repeat the field's name are gone, and six long ones are shorter. Full 13,489 → 13,077
  tokens, core 7,826 → 7,565, with `create_rows`, `full` and `members` added. The cap in `toolSurface.test.ts` stays 13,500.

## Measured
Looking around a workspace of 1,884 pages and opening one folder two levels down: 6,500 → 523 tokens in 3 calls on both
sides (`agent-tasks-bench.ts`).

## Consequences
- In a big workspace a page three levels down is no longer in the first listing. `find_context` and `search` are the way
  to a page; the last line of the listing says how to open a level.

## Alternatives considered
- **A fixed depth of 2**: 5 lines in one workspace, 900 in another.
- **`create_page(copyOf)`**: left out. The duplicate route sets neither title nor parent, so one call would be three writes
  that can fail in between; it needs its own route first.
