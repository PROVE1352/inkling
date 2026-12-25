# 2782. Arranging pages is not an edit of them

- Status: Accepted
- Date: 2026-12-25
- Amends: 2590, 2591 (pin and title order moved `updated_at`), 0752 (what the workspace marker counts)

## Context
Dragging, pinning, sorting subpages by title and dividers all set `pages.updated_at`. Since 0.28.1 the workspace home and ⌘K list pages by
that time, so an old page that was dragged came up as "just now" (KNOWN-ISSUES PIN-1). The time was moved on purpose: the page list
answers 304 from a marker that is mostly `max(updated_at)`, and without it other members would not have seen the new order.

## Decision
- `PATCH /api/pages/:id` with nothing but `parentId` and `sortOrder`, and the pin, child order and divider routes, leave `updated_at`.
- The marker (`workspaceVersion`) gets a fourth part: a counter per workspace that these routes raise after their commit
  (`bumpTreeEpoch`). It is kept in the process with the boot id, like the index epochs beside it. A request between the commit and the
  bump keeps the old tag and asks again.
- A change of section (shared ⇄ private) still moves the time, of the whole subtree. The find_context cache knows who may see a page by
  that time and the access version, and a section change does not raise the access version.
- In the browser, the marker behind query blocks and charts counts each page's parent too: a move changes what a folder query finds.

## Consequences
- "Recently edited", `file.mtime`, "quiet pages" and the date in exports speak of edits only. `changes_since` still reports a move.
- Vault sync lists every page with its parent on each call, so a moved page still moves; its `revision` is `null` (unchanged), as documented.
- Times that a drag moved before this change stay as they are.

## Alternatives considered
- **A second timestamp for the tree**: a migration and a write on every edit path, for something one counter does.
- **Raising the access version**: it also drops lock caches and takes the exclusive write gate on every drag.
