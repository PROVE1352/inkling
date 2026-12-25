# 2922. Black ink is drawn light on a dark page

- Status: Accepted
- Date: 2026-12-25
- Relates to: 1340 (ink layer), 1511 (`read_ink`), 2481 (no PDF preview under ink), 2920 (ink tools)

## Context
The black pen writes `#111827`. On the dark page (`#191919`) that is 1.0:1, so what was written in the light theme was gone in
the dark one, and a person writing in the dark theme saw nothing under the pen.

## Decision
- The stroke is stored as it was: `#111827`. Only the web layer draws it differently, so `read_ink`, the API, exports and other
  clients see no change.
- Ink under a relative luminance of 0.045 (black, near black) gets the class `nd-ink-black`. `index.css` fills it with the
  page's text colour inside `@media screen` and `.dark`. A change of theme needs no render, and nothing is added to the path
  from pen to screen. Paper is white, so print keeps the stored colour.
- Over a picture, video, embed or PDF page the stored colour is right in both themes, because their ground does not follow the
  theme. The layer reads their boxes when it measures the column; a black stroke that touches one is drawn a second time in
  its stored colour, clipped to those boxes and shown on a dark screen only. The order of strokes stays.
- The outline of a stored stroke is worked out once and kept; the layer renders on every frame while the pen writes, so the
  second copies must not add to that.
- The black swatch looks as the pen writes, and its hint says that black is stored.

## Alternatives
- *Store a colour per theme, or "default" instead of a colour*: changes stored strokes and every reader of them.
- *`mix-blend-mode: difference`*: also changes ink over pictures, and makes the browser composite the page under the pen.
- *A light ground behind the ink in the dark theme*: the text under it is light too.

## Consequences
- Today no PDF preview is drawn under ink (2481); the rule covers it if that changes.
- A picture with a transparent dark ground still hides black ink, as before.
