# 2850. A vault sync revision is made of what its reader sees

- Status: Accepted
- Date: 2026-12-25

## Context
The metadata half of a sync revision holds the titles of the pages a note links to (ADR 0200), because
`[[Current Title]]` is part of the note. Two parts did not agree about who reads:
- the text leaves out titles the reader may not see (a private page exports as its shown text);
- the revision, and the list of notes "touched" since the cursor, used every title. A reader could tell
  that a page hidden from them was renamed or trashed (KNOWN-ISSUES C-L11).

The stored hash (`page_sync_hashes`) is one row per page and revision. With one revision for two texts,
whoever read last stored theirs. `vaultSyncGaps.db.test.ts` shows both results on the old code: the change
feed gave a member the SHA-256 of the text with the private title in it (enough to test guesses), and
when a link was pointed from an open page to a private one of the same name, the member's client was told
"same hash", kept the old link and wrote it back with its next edit.

## Decision
- `linkSigs` and the trashed targets of the change feed go through `visibleTo`, like the text. Readers
  have the same revision only when they have the same text, so a stored hash can only be found by a
  reader it is right for. No table or key changes.
- `page_links` is rebuilt some seconds after an edit. While a page of the workspace that the text links
  to is not in it yet, the hash is not stored.

## Alternatives considered
- **The reader (or their visible range) in the cache key**: a migration, one row per member and page,
  and the revision would still tell about hidden pages.
- **No cache**: every changed page is fetched once more by every client after every own write.

## Consequences
- Revisions of notes that link to pages their reader cannot see change once with this version: the note
  is fetched and found equal, or an upload is answered 412 and merged. Nothing is overwritten. A vault
  delete of such a note is answered 412 once and the note comes back.
- Readers with different views of a page take turns storing the hash; the other one fetches.
- When a linked page becomes private, the note of the others changes only with its next fetch.

## References
- apps/server/src/routes/sync.ts (`linkSigs`, `linksIndexed`, `renderPage`)
- apps/server/src/routes/vaultSyncGaps.db.test.ts
