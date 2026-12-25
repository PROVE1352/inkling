# 2690. One menu for a page in its three places

- Status: Accepted
- Date: 2026-12-25
- Amends: 2590–2592 and 2598 (where their items are)

## Context
A page has a menu in three places: the ⋯ of its sidebar row, the right click on that row and the ⋯ over the open page. The
first two shared a list, the third had a list of its own without the most basic items (rename, duplicate, delete) and with
other words for the same thing. The row's list had 13 items behind "More" and pushed the menu past the window.

## Decision
- `lib/pageMenu.ts` says which items there are, for whom and in which order, as ids; `components/usePageMenu.tsx` gives them
  words, icons and actions. All three places use both, so they cannot drift apart. A test compares the two lists.
- First level, the same everywhere: new subpage, rename, duplicate, copy link, move, share | export, more | delete.
- **Export** and **More** are submenus (ADR 2691). More has seven items on a row: favorite, pin, divider, title order,
  subfolder, sub-database, save as template.
- What is about the open page is only over the open page: full width and the edit lock in More, and **Page tools** (page
  notifications, save for later, present, split, verify, what an agent reads; pen mode too when the only pointer is a
  mouse, otherwise it stands at the top). The divider is typed in the tree, so only the row has it.
- What is done to a page once, if ever, is a command of the open page instead of a menu item: expand into canvas, and the
  place of the agents' new pages. Full width and the lock are commands as well. The conditions are the ones the items had
  (`canRunOnPage`), and the server checks as before.
- What a person cannot do is left out, not shown grey. A guest keeps new subpage, rename, copy link, new subfolder and full
  width in one flat list.

## Alternatives
- *Keep everything, in sections with headings*: the same length; the length was the complaint.
- *Let people arrange the menu*: a setting to solve what a shorter list solves for everyone.

## Consequences
- The place of agent pages and expand-into-canvas need the page open first. Workspace settings › Connected agents still
  shows and clears the former.
- A new page action needs an id in `pageMenu.ts`, a row in `LOOK` and a function in `run`; the types ask for all three.
