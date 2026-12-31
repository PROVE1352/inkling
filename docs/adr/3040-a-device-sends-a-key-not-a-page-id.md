# 3040. A device sends a key for a new page, not an id

- Status: Accepted
- Date: 2026-12-25

## Context
A page written without a connection needs its id at once: links to it, its text on the device and its subpages all name it. A request
whose answer was lost has to be sent again without making a second page. So the browser must have a say in the id, and until now only
the server had one. Taken as it comes, an id from a client could be the id of somebody else's page, of a page in the trash, or of one
deleted for good that links still point to; and "that id is taken" would tell a member that a page they may not see exists.

## Decision
- `POST /api/pages` takes `clientKey`, 32 hex digits. The page's id is the first 16 bytes of
  `SHA-256("inkling:page:" + account id + ":" + key)`, marked as a version 8 UUID. Both sides compute it (`packages/shared/src/clientPageId.ts`).
- The same key from the same account answers with the page already made, as it is now, also from the trash (`deletedAt` set). Webhooks,
  the change feed and automations fire once. This is looked up before the parent is, because the page may exist and its parent be gone
  since, and once more under the workspace's tree lock, so eight requests at the same moment make one page.
- A key used in another workspace, or for a page its author cannot see any more, is 409 `CLIENT_KEY_USED`. Any other form is 400.
- People's own sessions only. A bearer request is 403: a connection has a range and pages it may not see, and no device to write on.
- Everything else about making a page is unchanged: membership, guests, the edit lock, published folders, depth, limits.

## Consequences
- A client cannot name a page it did not make, so there is nothing to refuse and nothing to learn from a refusal.
- Every device of a person computes the same id from the same key. A key derived from a workspace is one page there, whoever comes
  first (the folder of ADR 3043).
- Purging a page frees its key: a request that was still under way makes it again. That keeps the text, which is the better mistake.
- The hash is about forty lines of our own: `crypto.subtle` is missing on a plain-http address and answers only later.

## Alternatives considered
- **Taking the id itself** and answering 409 when it exists: an oracle for ids, and ids of purged pages could be used again on purpose.
- **An `Idempotency-Key` header with a table of answers**: a migration and a cleanup job, and the device would still not know the id.
- **Temporary ids replaced after the upload**: every link, open tab and stored copy would have to be rewritten.

## References
- apps/server/src/routes/pages.ts (`madeBefore`), apps/server/src/clientPages.db.test.ts
