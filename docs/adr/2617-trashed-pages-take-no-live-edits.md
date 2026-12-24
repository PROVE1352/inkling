# 2617. A trashed page takes no live edits, and its open tabs come back with a restore

- Status: Accepted
- Date: 2026-12-24

## Context
A collaboration connection is authorised once, when it opens. Moving a page to the trash left the open tabs
of the page and its subpages connected and writable, so people kept typing into a deleted page. ADR 0754
closes connections when access changes, with 4403 `permission-changed`; the web app then marks the page as
denied and does not connect it again without a reload, which is wrong for something a restore undoes.

## Decision
- After the trash commits, every live connection to the trashed pages (the whole subtree) becomes read-only
  on the server, and the client gets the "authenticated, read-only" message, so an open editor turns
  read-only at once. No new message type: clients already handle it.
- Then the open documents are stored before the request answers, so edits the server had taken are in
  `page_docs`. The order matters: nothing can be applied after that store.
- An edit sent later is answered "not applied". It stays in the tab as unsaved.
- A restore closes the sockets of the read-only connections to the restored pages with an ordinary close
  (4000). The tabs reconnect, are authorised anew (locks and roles as they are now) and send what they still hold.

## Alternatives considered
- **Close with 4403**: the tab stays denied after a restore.
- **Close with an ordinary code**: the reconnect is refused while the page is in the trash, with the same result.
- **Check `deleted_at` on every message**: a query per keystroke.

## Consequences
- One browser socket carries all open pages of a tab, so a restore reconnects them all (about a second).
- A connection that is being authorised in the very moment of the trash can still come up writable, as with
  lock changes (ADR 0970).
- A tab that reconnects while the page is in the trash is refused, and opens the page again after a restore.

## References
- apps/server/src/liveConnections.ts (`freezePageConnections`, `thawPageConnections`),
  apps/server/src/routes/pages.ts, apps/server/src/trashConnections.db.test.ts
