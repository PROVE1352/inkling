# 2692. Import and export in the settings, seven tabs, every part found by name

- Status: Accepted
- Date: 2026-12-25
- Amends: 0945 (workspace settings screen), 1402 (command palette), 2507 (disabled features)

## Context
The workspace menu held four rows for importing and exporting, used a few times in the life of a workspace, next to
switching workspaces, used every day. The settings screen already had ten tabs, too many for one row on a laptop.

## Decision
- The four actions and the setting "who can export" are one part of the workspace settings, **Import and export**
  (`components/WorkspaceFiles.tsx`). Every member sees it. Without the right to export the button is replaced by a sentence;
  the Notion row is gone when `DISABLED_FEATURES` has `notion-import`. Routes and permissions did not change.
- Eleven parts share seven tabs: audit log, review and large pages are **Manage**; webhooks and Slack are **Integrations**;
  leaving and deleting stand at the end of **General**. The address keeps naming the part (`?tab=audit`), so old links open
  what they always did. A group with one visible part goes by that part's name (a member sees "Review").
- `lib/settingsPlaces.ts` lists the parts of the personal and the workspace settings with who sees them. The screens and the
  search both read it, so a search never names a part the person would not be shown.
- ⌘K shows up to six commands and settings parts after the pages, by name, from two characters on and without scattered
  matches, and only once the pages have answered, so Enter never runs a command in place of opening a page. ⌘P has them all.

## Alternatives
- *A redirect from the old addresses to new ones*: more to keep, and the part would still have to be named.
- *Manage as one long page*: the audit log is long, so everything under it would be out of sight.
