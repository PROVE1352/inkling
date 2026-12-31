# 3111. With offline copies off, an edit is still kept until it is stored

- Status: Accepted
- Date: 2026-12-27
- Amends: 2203 (off meant that nothing is ever written)

## Context
In a browser tab offline copies are off by default, because the computer may be shared. Most writing happens there, and there a killed server or a
closed tab lost what was not stored (ADR 3110), and a page typed on without a connection was lost with its tab.

## Decision
- At the default, a page that is only read writes nothing. With the first edit the page goes into the same store (`temp`), what follows is
  appended every 0.4 s (a canvas, which waits for the typing to rest first, at once), and the record is deleted when the server has stored the last edit: a few seconds after the last letter.
- It is the whole page and not the edit alone. An edit cannot be shown, checked or kept as a recovery item without what it was typed into, and
  what others typed just before it may have been lost with the same server.
- **Somebody who turned the setting off** keeps nothing at all, as before. Pages for reading, the page list and new pages still need it on.
- Everything of ADR 2203 holds: signing out, a session that ended and another account delete it; so does a page the person may not see any
  more. An app of the same browser with the setting on keeps its copies; the tab does not delete them.
- The sync check is asked only while there is an unstored edit. A page that is read reconnects as it did.
- A record with nothing of this tab in it is never made for somebody else's words, and after a pause in which their words were passed over the next
  edit writes the whole page again. While a copy calls itself durable, the device alone is enough to bring the edits back.
- **Closing the tab still asks** when it holds an edit no server has had. The edit would be there at the next start, but if the session has ended
  by then (expired, password changed) or somebody else signs in, it is deleted unseen. In an app with the setting on it does not ask, as before.
- Storage that is blocked, full or silent is not mentioned, and no page waits longer than 0.8 s for it. It then works as before this change.
- At the next start what is left goes up without the page being opened (ADR 3044).

## Consequences
- On a shared computer the text of a page somebody was editing can stay on the disk when the tab is closed within seconds of the last letter, or
  while the server is away, until the app is opened there again. It is out of reach for another account, not for somebody with the files.
- A page typed on through an outage now goes through the sync gate in every tab: after a restore meanwhile it becomes a recovery item instead of
  being merged unseen.

## Alternatives considered
- **Turning the setting on for everybody**: keeps up to 200 pages for reading on computers that are not theirs.
- **`localStorage` or `sessionStorage`**: synchronous, 5 MB, and the second one ends with the tab.

## References
- apps/web/src/lib/offline/pageCopy.ts (`onlyUnsent`), runtime.ts, store.ts; unsent.test.ts
