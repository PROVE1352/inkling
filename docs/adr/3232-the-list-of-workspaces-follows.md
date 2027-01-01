# 3232. The list of workspaces follows in every open window

- Status: Accepted
- Date: 2027-01-01

## Context
A workspace made in one browser was not on the list at the top left of another one that was open, until that one was loaded again. The list was read again on
`{t:'notifications'}` only, and the server sent that when an agent had made the workspace or somebody had added the person; not when the person did it, joined by a link, left,
or arranged the list, and not when the name changed. Nothing asked for the list by the clock.

## Decision
- A message of its own on the person's inbox, `{t:'workspaces'}`, without content. It is sent after the change has committed to those whose list is another one: who made, joined
  or left the workspace, whose role changed, who gave it away, who arranged their groups, order or archive, a guest whose page access came or went. A new name or icon goes to everyone who has the
  workspace and has the app open. Where `{t:'notifications'}` goes to the same person it is not sent as well.
- The web app reads the workspaces and their groups again, through the same watch as the other lists (ADR 3125): several notices are one reading, spread over 200 to 500 ms so that a large
  team does not ask in the same instant, and a hidden tab reads when it is looked at. The window that is just arranging the list leaves it to its own reading at the end.
- For a notice that was missed (asleep, no connection): opening the menu reads the list again when it is older than five seconds. What is there is shown meanwhile.

**Not chosen: asking by the clock.** It is a request from every window for something that changes once in a while. **Not chosen: `{t:'notifications'}` for all of it.** It also reads the bell, the
threads and the reminders again.

## Consequences
- Somebody who is removed from the workspace they look at, or whose workspace is deleted, is sent to the start as before: that follows from the list. After a removal it comes sooner.
- Changes of what members may do (the settings of a workspace) are not announced; the list has them at the next reading.

## References
- apps/server/src/workspaceListNotice.ts, apps/web/src/workspaceListingApi.ts, AppLayout.tsx (`InboxRealtime`), WorkspaceSwitcher.tsx; workspaceListNotice.db.test.ts
