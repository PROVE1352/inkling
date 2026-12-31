# 3150. An id is written one way

- Status: Accepted
- Date: 2026-12-27

## Context
PostgreSQL finds a page by its id in capitals as well as in small letters, and so did our validation. What the server keeps in memory
is told apart by the id as text: open documents, their connections, the lists of who may see what. A member who connected to live
editing with the id in capitals therefore got a second document for the same page:

- a lock did not reach that connection, and neither did being removed from the workspace: what they typed was still stored;
- both documents wrote to the same row, so one overwrote what the other had stored.

It takes a connection made on purpose, by somebody who could open the page when it was made. A REST request with such an id had a milder
form of the same: it did not find the open document. Tools for agents already wrote ids in small letters.

## Decision
- Live editing refuses a document name that is not in small letters.
- Every id in a request is read with `z.uuid().toLowerCase()`; `apps/server/src/idCase.test.ts` fails for a new one that is not.
- The web app rewrites an address with ids in capitals (`apps/web/src/lib/idCase.ts`), so that such a link still opens.

## Alternatives considered
- **Comparing without regard to case wherever ids meet**: many places, and the one that is forgotten is the hole.
- **Renaming the document at the connection**: the protocol sends the name with every message, so client and server have to agree on it.

## References
- apps/server/src/collab.ts, apps/server/src/roleConnections.db.test.ts
