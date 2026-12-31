# 3158. The same kept copy is one item

- Status: Accepted
- Date: 2026-12-27

## Context
Edits that cannot go on the page any more (an older version was restored, the page is in the trash) are kept under "Recovery". Two pieces of
the app come to that decision by themselves: the page open in a tab, and the upload of what waits from other pages. On a slow computer both got there
before either had removed the copy, and the same words were listed twice. A check for it existed for one reason ("both") only, and looked before it
added, in a transaction of its own.

## Decision
- `addRecovery` looks for an item of the same page and reason with the same content in the transaction that adds, and gives it back.

## Alternatives considered
- **One queue for both pieces**: they also run in different tabs.
- **One item for each page**: two different sets of words of one page are both worth keeping.

## References
- apps/web/src/lib/offline/store.ts, idbStore.ts, docs/adr/3111-*, 3145-*
