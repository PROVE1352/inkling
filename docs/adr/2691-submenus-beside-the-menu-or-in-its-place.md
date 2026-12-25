# 2691. Submenus open beside the menu, or in its place on a phone

- Status: Accepted
- Date: 2026-12-25
- Amends: 1281 (motion)

## Context
"More" opened in place: the menu grew under the pointer, moved up to stay in the window, and in a low window scrolled as a
whole, so its first row was cut at the border.

## Decision
- `components/MenuList.tsx` draws a list with submenus. A submenu stands beside the menu, right if it fits, else left, level
  with the item that opened it (`flyoutPlace`, unit tested). Without room on either side it takes the place of the list,
  with a way back on top.
- It opens by pointing (120 ms), pressing, Enter or →. ← goes back to the item. Escape closes the menu. Another item closes
  an open submenu only after 260 ms, so the slanted way to it is safe without drawing a triangle.
- The submenu is a child of the menu's box in the DOM and `position: fixed`: presses and focus in it count as inside for
  whoever closes the box, and the box does not clip it.
- Only the list scrolls (`.nd-scroll`, faded edges); the box never does, so a row is never cut at the border.
- Opening stays at 120 ms of opacity and scale together; closing is at once. Neither under `prefers-reduced-motion`.

## Alternatives
- *Popover per submenu*: two popovers that must know of each other to not close each other.
- *The browser's popover and anchor positioning*: not in every browser we support, and no answer for the phone.
