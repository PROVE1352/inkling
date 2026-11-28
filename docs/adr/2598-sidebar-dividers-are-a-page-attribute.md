# 2598. Sidebar dividers are an attribute of the page below them

- Status: Accepted
- Date: 2026-11-28

## Context
Long sibling lists in the sidebar ("00 Summary" … "11 Graphs") are hard to scan. People want to split them into
groups by eye and name the groups, without moving pages into folders (a folder changes paths, links in
exports and what `list_pages` shows an agent).

## Decision
- A divider is a property of a page: "draw a line above this page's row". `pages.divider_before` (boolean, not null,
  default false) and `pages.divider_label` (text, null), migration 0066. Existing pages have none.
- The label is trimmed; an empty label is stored as null (a plain line). After trimming it may be at most 40
  characters (Unicode code points, so 40 Hangul syllables or 40 emoji are fine). A longer label is **refused** with
  400, not cut: a silently shortened label would look like a save bug, and the web field already stops at 40.
- `PUT /api/pages/:id/divider { on: boolean, label?: string | null }` → `{ page }`, browser session only (a token gets
  403), with the rights of the pin route (docs/adr/2590-*): people who may edit the page (edit lock, page levels);
  guests 403, people outside the workspace 404. `on: false` clears the label as well.
- Like a pin, the change bumps the page's `updated_at` so the tree's ETag moves and other members' sidebars pick it
  up on their next poll. It is not a body change: no `page_changes` row, no version snapshot, no reindex, no audit
  entry. Only the page row is written.
- `PageMetaDTO` carries `dividerBefore?: true` and `dividerLabel?: string`, present only when set, so lists without
  dividers keep their size.
- Because it lives on the page, it moves with the page (drag, move dialog, title-sorted parents) and goes to the
  trash and back with it. Duplicates, pages made from a template, export and import do not carry it: those paths
  copy named columns and the divider is about where a page sits in this sidebar, not about the page.
- The web app draws one thin line in the border color, with the label in small faded text above its left end,
  indented to the page's depth. It is drawn for the first sibling too (the label then heads the group). Menu items
  in a row's ⋯ and right-click menu: **Add divider above**, or **Rename divider** / **Remove divider** when there is
  one. Adding opens the label field at once (Enter or leaving the field saves, Escape cancels); double-clicking the
  divider opens the field again.
- Agents do not see or set dividers: `list_pages` prints the same text with or without them, and there is no tool.

## Alternatives
- A divider as its own tree item (a new page kind or a `sidebar_items` table). Every place that walks the tree would
  learn a new kind: search, `list_pages` and the other MCP tree outputs, the trash, permissions and locks, exports,
  imports, drag and drop, sort order. A divider would need its own owner, its own rights and its own life in the
  trash, for a line of pixels.
- A divider *below* a page. "Above" makes the label read as the heading of what follows, and a title-sorted parent
  still puts the heading in front of the page that starts the group.
- Cutting labels at 40 characters. Rejected for the reason above; the field's own limit keeps people from hitting the
  400 in practice.
- Per-person dividers. The tree's arrangement is the workspace's (as pins are, docs/adr/2590-*), and a group label
  written for the team should be seen by the team.

## Consequences
- A divider belongs to its page: removing the page from a group (dragging it elsewhere) takes the divider along. To
  keep a group heading in place, put it on the page that will stay first.
- Under a parent sorted by title (docs/adr/2591-*), the divider follows its page into the title order, which may not
  be where it was drawn before the switch.
- Read-only members see dividers but cannot change them.
