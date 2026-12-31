# 3171. Groups of workspaces stand inside groups, three levels deep

- Status: Accepted
- Date: 2026-12-31

## Context
With many finished contests the groups themselves became a long list ("Contests", "Contests, done", "Contests 2025"). The organizer
also showed every group twice: as a heading over its workspaces, and again in a list of groups at the bottom, where alone it could be
renamed, moved or deleted.

## Decision
- **`workspace_list_groups.parent_id`** (migration 0080), null = at the top. Groups made before are at the top. Up to **three levels**
  (`WORKSPACE_GROUP_DEPTH_MAX`): enough for "Contests / Done / 2025", and the names still have room on a phone.
- **The server keeps it a tree.** Making, moving and deleting a group run one at a time per person under the advisory lock that
  creating already took, on the groups as they are at that moment. So two moves at once cannot put two groups into each other. Into itself or what
  is inside it, or past the third level: 400. Another person's group, as the parent or as what is moved: 404 (ADR 2302). The rules are one pure
  function, `placeGroups` in `@inkling/shared`, which the open screen uses for what it shows before the answer.
- **Moving** is the call that orders: `PUT /me/workspace-groups/order` takes `parentId` beside `ids`, and the listed groups join that group with all they
  hold. Without `parentId` every group stays in its own: a tab from before 0.42 only changes the order.
- **Places count through the whole tree**, each group before the ones inside it. GET answers in that order, so a tab or a server without parents
  shows a sensible flat list.
- **Deleting** a group moves what is in it up one level: the groups inside take its place, its workspaces go to the end there (at the top:
  without a group, as before). `ON DELETE SET NULL` is for a server that knows no parents: there the ones inside come to the top.
- **Archive all** includes the groups inside. In the switcher a folded group takes the ones inside along and its number counts them; the open
  workspace still shows under it.
- **Organizer**: one part per group. Its heading has the handle and the menu (rename, new group inside, up, down, into another group,
  archive all, delete), and a group inside another one stands further in, nothing else marks it. The list at the bottom is gone; the field for a new group stays.
- **Dragging a group** follows the page tree: the middle of a heading is "inside it", between two parts a line shows the place, and the rows stay where they are.
  Where a space belongs to more than one level, going sideways picks it (`lib/groupDrag.ts`). With the keys ↑/↓ walk the same places and ←/→ change the level.
  Everything can be done from the menu too. Workspaces are dragged as before (ADR 2305).
- `listing.group` stays the group's own name; a group inside another one adds `groupPath` ("Contests / Done"), which list_workspaces prints as `"group"`.

## Alternatives considered
- **Any depth**: names on a phone run out of room, and a list of at most 50 groups does not need it.
- **A stored path or depth**: it has to be rewritten for everything inside on each move, and the whole list is at most 50 rows that are read anyway.
- **Deleting what is inside with the group**: groups hold no content of their own, but making them again is work. Up one level loses nothing.

## Consequences
- To take the migration back: `ALTER TABLE workspace_list_groups DROP COLUMN parent_id;` All groups are at the top then. 0.41 runs on the database as it is.

## References
- packages/shared/src/workspaceListing.ts, apps/server/src/routes/workspaceListing.ts, apps/server/drizzle/0080_workspace_group_parent.sql
- apps/web/src/components/WorkspaceOrganizer.tsx, WorkspaceSwitcherList.tsx, lib/groupDrag.ts, lib/workspaceListing.ts (+ test)
- docs/adr/2300-* .. 2305-*
