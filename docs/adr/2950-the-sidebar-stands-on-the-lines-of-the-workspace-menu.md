# 2950. The sidebar stands on the lines of the workspace menu

- Status: Accepted
- Date: 2026-12-25

## Context
The workspace menu opens over the sidebar, and what is under it looked like another app: icons at four different distances
from the edge (menus 17px, favourites 15px, tree 50px, sections 23px), grey names, rows of 28, 32, 40 and 44px, full-width
lines, and titles cut early because two hidden buttons kept their room at the end of every row.

## Decision
- One column for every icon and one for every name (`components/sidebar.css`): the same place, to the pixel, as the icons and
  names of the open menu. What folds hangs its arrow in the 15px before the icon, so folding costs no indent.
- "New page" and "Search" are tiles at the top, as in the menu and on the home screen. Search stays one of the menus a person
  can hide (docs/adr/1020-*); its place in the saved order is kept but not used.
- A divider with a name is only its name; a line is drawn only for a divider without one, from the icons to the end of the
  rows. The foot has a short hairline while the list goes on behind it (2693), and the list fades there like every scrolling
  list in a menu.
- The buttons of a tree row take room only while they are there. They are clipped, not removed: the Tab key still finds them.
- Signs of a page (on the web, locked, AI, pinned) stand beside the title and are not cut with it.
- Under a finger every row is 44px: pages, the menus above and the foot below. Rows meet without gaps, so the room to press
  is the row itself; menus that no longer fit fold as before (1640). A section's name keeps 36px and is pressed in the 8px
  above it too.

## Alternatives
- *The arrow at the end of the row*: gives the same column, but the arrow leaves the place where every file tree has it.
- *Trash and settings as icons beside the name*: frees 72px for the tree; two words that everyone finds are worth more.
- *Search first in the row of menus, as before*: keeps its saved order, but the two things done most are then a row like others.

## Consequences
- Settings → Sidebar shows Search over the list of menus with a switch only: it can be hidden, not moved.
- A new row of the sidebar uses `.nd-side-row` with an `.nd-side-icon`, or it stands off the column.
