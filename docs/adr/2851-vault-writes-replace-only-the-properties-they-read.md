# 2851. A vault write replaces only the properties it was compared with

- Status: Accepted
- Date: 2026-12-25

## Context
`PUT /pages/:id/sync/md` compared the metadata half of the token, parsed the note, wrote the body through
the live document and then set `properties` and `aliases` without a condition (KNOWN-ISSUES A-M6). Two
notes with different new properties sent at the same moment were both answered 200 and one property was
gone (every round in `vaultSyncGaps.db.test.ts`); a property changed in the app in that time was lost too.

## Decision
- The page is read with an md5 of its stored `properties` and `aliases` (their jsonb text, so numbers
  JavaScript rounds compare equal to themselves).
- Right before the body is written the md5 is read again; if it moved: 412 and nothing is written.
- Right after it the properties are set `WHERE` the md5 is still the one read. No row: the body is in,
  the properties are the other writer's, and the answer is 412 with the current version. The client
  merges it with the note as after any 412 and sends its frontmatter again.

## Alternatives considered
- **One transaction around both**: a row lock held while waiting for the live document can deadlock with
  the store hook.
- **Properties first, then the body**: typing in the body is far more frequent than property changes, so
  the half-done case would be common, and undoing the properties is a second race.
- **A `meta_version` column** (the fix first noted for A-M6): a migration, and every writer of properties
  would have to raise it.

## Consequences
- After a 412 the body may already hold the note's text. The merge finds equal lines on both sides.
- In the milliseconds between the second check and the update a refused write is still half done; it is
  never silent.

## References
- apps/server/src/routes/sync.ts (`metaSum`, the PUT route)
