# 3042. Text the server never got outlives the session

- Status: Accepted
- Date: 2026-12-25
- Amends: 2203 (when device copies are deleted)

## Context
Device copies are deleted when the session ends or another account signs in (ADR 2203). They are copies: the server has the page. A page
written without a connection (ADR 3041) exists nowhere else. A session lasts 30 days, so a phone that comes back from a trip may find its
session over, and deleting at that moment would destroy what was written on the way, without a word.

## Decision
- Nobody was asked (a 401, or another account signing in): everything goes as before, except pages the server does not have in full and
  recovery items made of such pages. They keep their owner's id as key and there is no `me` to start from, so the app shows them to nobody.
  When their author signs in on this device again, they go up, and recovery items can be brought back at once.
- The next account learns nothing of them: no count, no size, no title, no question on signing out, nothing in Settings.
- They also go up when the next account turned offline copies off meanwhile. The store then serves only until they are up (or brought back)
  and keeps nothing else; after that nothing of theirs stays. Signing out with the setting off keeps them, too.
- The person asked for it (logging out, "Delete now", turning the setting off): their own go, after the question that names how many. Those
  of another account stay, since that person was not asked.
- After 30 days without their author they are deleted, at the next sign-in.
- Unsent edits to pages of the server are deleted as before. Such a copy holds the whole page, which the person may have lost access to.

## Consequences
- On a device that was signed out from elsewhere, a person's own unsent pages remain in the browser's storage for up to 30 days,
  unencrypted like every copy (KNOWN-ISSUES OFFLINE-2). Pages of the workspace do not.

## Alternatives considered
- **Deleting them too**: consistent, and the one case where a session ending destroys work.
- **Asking the next account**: they would be told of somebody else's notes and could only guess.
- **Keeping unsent edits of existing pages as well**: a decision about other people's text; left for its own change.

## References
- apps/web/src/lib/offline/store.ts (`outlives`), idbStore.ts (`clearAll`), runtime.ts (`wipeOffline`)
