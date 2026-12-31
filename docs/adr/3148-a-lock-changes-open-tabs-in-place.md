# 3148. A lock changes open tabs in place

- Status: Accepted
- Date: 2026-12-27

## Context
Locking or unlocking a page closed every connection to it and to the pages below with 4403 (ADR 0970), so that clients would
authenticate again. The web app does not: since ADR 0754 it takes 4403 as "this page is closed to you" and waits for a reload. Two
people who had a page open while its owner locked and unlocked it both went on typing, and neither the server nor the other
person got a word until each reloaded. Nothing was lost (the device copy held it), but the page only said "Disconnected".
Designating a page as instructions for agents did the same. ADR 2721 had solved this for roles and left locks as they were.

## Decision
- `setPageLock` and `setInstruction` call `refreshPageAccess`: everyone who has one of the pages open gets the rights a new connection
  would get, by the rules of ADR 2721. May no longer edit: read-only at once, in place. May edit now: the socket reconnects by itself.
  Unchanged: not touched, so whoever may edit under the lock types on.
- The route answers when that is done. `bumpAcl` asks for the same refresh by itself; a run that has not begun answers both.
- `closePageConnections` stays for pages that are gone (a split that was undone).
- A person whose own level on a page changes, or is taken away, goes the same way; they are cut off when they may no longer see the page.

## Alternatives considered
- **Let the web app connect again after 4403**: then a person who lost the page would knock forever, and old tabs would still wait.
- **Close with an ordinary code**: every tab of the subtree would reconnect at once, also the many whose rights stay the same.

## Consequences
- A tab asks who may edit when it hears of a lock. Until the answer is there it goes by the scope of its live connection; before 0.38.1 it counted as
  read-only for that moment, the editor was taken off and put back, and letters typed then were lost.
- Between the commit and the refresh an edit already on its way can still be taken, as with a role change. That is a few queries for each
  person who has the page open, one after the other, and refreshes asked for earlier, also of other workspaces, come first: with 24 people
  typing the route answered after 1 to 2 seconds. Nothing is taken after the answer.

## References
- apps/server/src/liveAccess.ts, apps/server/src/editLock.ts, apps/server/src/agentInstructions.ts, apps/server/src/roleConnections.db.test.ts
- docs/adr/0754-*, 0970-*, 2721-*
