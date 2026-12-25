# 2693. Lines that are there only while something scrolls under them

- Status: Accepted
- Date: 2026-12-25

## Context
The sidebar's edge, the bar over the page, the foot of the sidebar and the separators of a menu were all full hairlines. On
a dark screen they cut an almost empty window into boxes.

## Decision
- The sidebar's edge has no line: its ground differs from the page's in both themes.
- `.nd-bar` (the bar of a screen) has its line only while the part under it, `.nd-under-bar`, is scrolled. `.nd-foot` (the
  foot of the sidebar) has one only while the page list, `.nd-over-foot`, goes on behind it. Both are CSS scroll timelines
  with a name in the scope of `.nd-bars`: no listener, nothing to reset when a page changes. A browser without
  `timeline-scope` keeps the line.
- `.nd-menu-sep` separates groups in a menu: 1px with air on both sides.
- It follows the scroll position and is not motion, so `prefers-reduced-motion` leaves it.

## Alternatives
- *A scroll listener on the layout*: has to find the right scroller of every screen and forget it on navigation.
- *Shadows*: the same edge, heavier.

## Consequences
- A new screen puts `nd-bar` on its header and `nd-under-bar` on its scroller; a test checks every page with such a header.
