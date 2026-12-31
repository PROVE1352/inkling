# 2942. The pen keeps the column its first strokes had

- Status: Accepted
- Date: 2026-12-25

## Context
Over the title of a page stood 80px (phone) to 96px of nothing: room for "Add cover" and "Add icon", which only a pointer
that hovers ever shows. Handwriting (`page_ink`) is stored by its distance from the top of that column, so taking the room
away would move every stroke against its text.

## Decision
- Reading has 20px on a phone and 52px with a mouse. While the pen is on, the column has its old heights
  (`PEN_COLUMN`, `PEN_LEAD`, `PEN_ROW` in `lib/pageHead.ts`); ink is drawn only then, by one component, so old and new
  strokes share one frame and nothing stored changes. The scroll position takes up the difference: what is being read
  stays where it is on the screen, also on a page shorter than the screen (`PEN_SCROLL`).
- The lines between title and text (locked, verified, written by AI) lose their frames and keep their boxes.
- Without a pointer that hovers, cover and icon are in the page menu. The unseen buttons over the title could be pressed there.

## Alternatives
- *Subtract the difference when ink is drawn and stored*: two frames in the data as soon as an older app writes, and
  `read_ink` would have to know which one a stroke is in.
- *Rewrite the stored strokes*: the difference depends on the width of the screen that wrote them.
- *Leave the room*: a sixth of a phone's screen on every page, for a mode most pages never use.

## Consequences
- These heights are frozen, and so is the height of whatever else stands over the text. `lib/pageHead.test.ts` holds them.
- Adding or removing a cover or an icon moves the text under existing ink, as before.
- Measured on made-up pages (phone, tablet and desktop, with and without cover and icon): the text stands at the same
  distance as before to 0.01px, and moves by 0px when the pen comes on or goes off.
