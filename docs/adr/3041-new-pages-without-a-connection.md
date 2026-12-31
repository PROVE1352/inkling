# 3041. New pages without a connection

- Status: Accepted
- Date: 2026-12-25
- Amends: 2202 (the tree was read-only offline)

## Context
Without a connection a page could be read and edited but not made. On the way somewhere one had to find an old page to write in.

## Decision
- **With a connection nothing changes**: the server makes the page first. When it does not answer within 2.5 s, or there is no network,
  the page is made on this device under the key that request carried (ADR 3040). Documents and folders; databases, canvases and templates
  still need the server.
- **On the device** a new page is a record (key, place, title, what else was changed) and an ordinary device copy (ADR 2200) whose edits
  are all unsent, written in one transaction. The copy starts with the first paragraph already in it, so two tabs that open the page write
  into the same document. The records stand among the snapshots of the existing database: a higher database version would lock out a tab
  that still runs the build before.
- **The tree** shows these pages where they were made. Renaming, moving and deleting them changes the record.
- **Going up** (`lib/offline/outbox.ts`): parents first, one request per page; then its title and place, wherever the answer
  says something else than the device (an earlier request may have made the page although its answer was lost, and the title was typed or the page
  moved to the private section since). Only when both agree does the page count as made and its text goes up, through the sync gate (ADR 2201); the record goes only when the server has acknowledged the text. The gate of an editor
  that is open on such a page waits for it to be made: the 404 of a page that does not exist yet would read as "no access" and delete the
  only copy.
- **When its place is gone** (parent in the trash, locked, published): the page stands at the top of the person's private section, and a
  line says so. Private, because the place it was meant for may have been, too.
- **When there is no workspace for it** (removed, or a guest with nothing shared): the text becomes a recovery item.
- **When the server refuses it for another reason** (a full workspace): it stays here, the line above the page says why, the pages after it
  go on, and it is tried again on the next start, when the network comes back and on "Retry".
- **When the server fails on one page** (an internal error, not a proxy's 502 to 504): the same line and the others go on, and it is tried again
  by itself like everything that waits.
- A page written for the private section says so also when it names a parent. If that folder has been shared since, the server refuses, and the page
  goes to the top of the private section: not even its title is made in the shared one.
- NUL characters and halves of a character pair are taken out of titles and quick notes; the database cannot store them.
- **Deleted before it went up**: a page with nothing in it just goes. One with text goes up as a private page and straight to the trash,
  where every other deleted page is. Undo works until then.
- It is tried again after 3, 6, 12, 30 and 60 s while something waits, and at once when the network or the tab comes back.

## Consequences
- With "Keep offline copies" off (the default in a browser tab) there is nowhere to keep a page: making one says there is no connection and
  which setting helps. Until now the request waited unseen and the page opened much later.
- For a moment after the connection is back the server does not know a page that is open, and questions about it (comments, lock) get 404.
  They are asked again once it is made.
- A page made while offline has the time it went up as its creation time.

## Alternatives considered
- **Always writing on the device first**: faster by one round trip, but every new page would start with a series of 404s.
- **Background Sync in the service worker**: missing in Safari, and the gate, Yjs and the socket would be needed in the worker again.
- **Sending the text with the request that makes the page**: a second way into a document, past the gate and its rules.

## References
- apps/web/src/lib/offline/newPages.ts, outbox.ts, OfflineUploads.tsx, apps/web/src/api.ts (`createPage`)
- outbox.test.ts, apps/server/src/clientPages.db.test.ts
