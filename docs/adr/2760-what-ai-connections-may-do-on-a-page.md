# 2760. What AI connections may do on a page: five levels, inherited, stored in one table

- Status: Accepted
- Date: 2026-12-25

## Context
A connection could be limited to a workspace or to one page tree, and an edit lock could stop agents on a page. There was
no way to say "AI does not see this page" or "AI may only add here" in the place where the page is, and a person who
wanted that made a second workspace.

## Decision
- A page has an AI level, which covers everything under it: **none** (not visible), **read**, **append**, **suggest**,
  **edit**. Nothing set anywhere above means `edit`: what a connection could do before.
- It counts for **every bearer request**: MCP, personal API tokens, `inklingctl`, vault sync. A browser session is never
  affected, nor are background jobs that act for a person.
- Stored in `page_role_access` with `role = 'ai'`, one row for each limit and author (2768). Roles for people can use the same
  table later. The migration (0068) adds no row for existing pages.
- All limits on the way up apply together, the strictest wins, and only an owner or admin can make an exception below one (2768).
  **None is sticky**: under a hidden page everything is hidden, whatever is set there. A visible page below a hidden one would give the hidden one away by its parent.
- Levels are compared as sets of rights, not by an order. `append` and `suggest` each allow something the other does
  not, so changing one into the other widens. Where two levels meet and neither contains the other, `read` applies.
- The level is laid over what the person and the edit lock allow. It never adds a right.

What each level allows a connection (the workspace's edit policy is in 2765):

| | none | read | append | suggest | edit |
|---|---|---|---|---|---|
| read, search, export | no | yes | yes | yes | yes |
| comment | no | no | yes | yes | yes |
| trash, restore | no | no | no | no | yes |
| move | no | no | no | no | yes |
| rename | no | no | no | no | yes |
| new sub-page, new row | no | no | yes (in the set form) | no | yes |
| text at the end of the page | no | no | yes (in the set form) | as a suggestion | yes |
| change text | no | no | no | as a suggestion | yes |
| change a cell | no | no | no | no | yes |

## Alternatives
- **Columns on `pages`.** One nullable column more on the widest table, and a second set for every later role.
- **Extending the edit lock.** The lock is about a page people agreed to freeze, with its own evaluation order for people.
  Hiding is not a kind of lock.

## Consequences
- A connection's rights on a page are read with one more statement only in a workspace that has any level.
- A personal API token counts as AI here although it counts as the person for the edit lock and the workspace edit policy.

## References
- apps/server/drizzle/0068_ai_access.sql, apps/server/src/aiRules.ts, apps/server/src/aiAccess.ts, packages/shared/src/aiAccess.ts
- 0970, 1200, 1251, 2610
