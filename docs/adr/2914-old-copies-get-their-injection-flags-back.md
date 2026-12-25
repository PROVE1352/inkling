# 2914. Copies made before 0.29 get their injection flags back

- Status: Accepted
- Date: 2026-12-25

## Context
Until ADR 2913 a duplicated page lost the injection flags of its sections (`page_chunks.suspicious`), while the row's hash, which
covers the flags, was copied. The index compares hashes, so it saw nothing to write, not even when another section of the
page was edited. A copy of a flagged page would never warn an agent or make its connection suggest-only (ADR 2040). The boot pass of ADR
0979 looks at flagged rows only.

## Decision
- `page_chunk_index.flags_version` (migration 0071) says which `INJECTION_RULES_VERSION` every section of the page was judged with. 0 means not known;
  that is every page at the update.
- A pass that starts 20 seconds after the server judges the pages below the current version: 50 pages at a time, 200 sections per
  read (about 20 ms of work), with a pause after each read. A page is marked when it is done, so a restart goes on where it stopped and a later boot finds
  nothing to do. It holds no transaction and no table lock: a row that changes is one update, and only when the row is still the one that was read.
- An index pass now compares the flags as well as the hash, and marks the page. An edited page is right at once.
- A copy takes the mark of its original. Newly found flags are written to the audit log as usual.

## Alternatives
- A new `CHUNKER_VERSION`: decodes and chunks every document again, to set a few flags.
- Looking for rows whose hash does not fit their flags, at every boot. It reads the text of all sections each time, and needs no column.
- Clearing the hashes in the migration. A long update of the largest table while the server is down, and flags only after the next edit.

## Consequences
- The column has a constant default, so adding it does not rewrite the table.
- Until the pass reaches a page, an old copy reads as before.
- A rule that flags more no longer needs a re-index: raising `INJECTION_RULES_VERSION` is enough.
