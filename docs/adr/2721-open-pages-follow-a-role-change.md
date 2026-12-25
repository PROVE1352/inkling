# 2721. Open pages follow a role change

- Status: Accepted
- Date: 2026-12-25

## Context
A collaboration connection is authorised when it opens. [0970](0970-subtree-edit-lock.md) closes connections when a lock
changes and accepted that a role change does not: an admin made a member kept writing the locked page open in their tab until
it reconnected. The same was true for the old owner after a transfer and for the former page owner of a locked page.
The other way round, someone who gained rights had to reload.

## Decision
- After the change commits, `refreshUserAccess(user, workspace)` asks for the pages that person has open there what a new
  connection would be allowed, and applies it:
  - may no longer edit: read-only at once and in place, as for a trashed page
    ([2617](2617-trashed-pages-take-no-live-edits.md)). Nothing is disconnected; an edit on its way is answered "not
    applied" and stays in the tab;
  - may edit now: the socket reconnects with an ordinary close and sends what the tab still holds;
  - may no longer see the page: closed with 4403 as before;
  - unchanged: not touched. Neither are other people.
- One run at a time, each reading the rights afresh, so the last of several changes wins. If the rights cannot be read, the
  person's connections in that workspace are made read-only and reconnect.
- Called for: a role change, an ownership transfer (both people), a guest who joins or is added, an accepted page
  invitation, a new page owner (old and new), and the heir of a deleted account. Removing a member or guest, page access
  rows, locks, sessions and account deletion already close connections.
- A person's upload with a `pageId` needs edit rights on that page. 0970 left it open because comments might need
  uploads; they have none, and every upload of the app goes into the body, the cover or the canvas.

## Alternatives considered
- **4403 for the person's pages**, as for a lock: the web app then treats the page as closed to them until a reload, and unsent
  edits wait in a tab that never reconnects.
- **Check the role on every message**: a query per keystroke.
- **Make the page writable in place too**: the provider counts acknowledgements, and a sync the client did not ask for
  would make that count wrong ("saved" while something is unsent).

## Consequences
- Gaining rights reconnects the browser socket, which carries every open page of that tab, for about a second.
- A connection that is being opened in the very moment of the change can still get the old rights (as with locks).
- Moving a page to where its reader may not see or edit it does not refresh open connections (KNOWN-ISSUES).

## References
- apps/server/src/liveAccess.ts, apps/server/src/liveConnections.ts, apps/server/src/roleConnections.db.test.ts
