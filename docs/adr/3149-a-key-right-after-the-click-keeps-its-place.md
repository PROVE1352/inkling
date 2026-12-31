# 3149. A key pressed right after the click keeps its place

- Status: Accepted
- Date: 2026-12-27

## Context
Click into a page, press End, type: now and then the words went where the click had been, in the middle of the line. With no pause
between the keys this happened 14 times in 40 (0.35.2 and 0.37.1 alike), at typing speed about once in 40, more often on a busy computer.

prosemirror-view, 20 ms after it gets the focus, puts its own selection back when the browser's differs: some browsers place the caret
wrongly on focus. When the page is busy the timer runs late, after the browser has moved the caret for End and before the
`selectionchange` that would tell the editor. The timer then takes the new caret for the wrong one and undoes it.

## Decision
- `patches/prosemirror-view@1.42.4.patch`: the timer leaves the caret alone when a key was pressed in the editor since the focus
  (`input.lastKeyCodeTime`, which prosemirror-view keeps itself). Everything else about it stays.
- `scripts/check-editor-pins.mjs` fails when the patch and the version of the override differ. When prosemirror-view is upgraded, look at
  `handlers.focus` first: the patch goes when the library has an answer of its own.

## Alternatives considered
- **A plugin of our own**: it cannot reach the timer, and taking over the whole focus handler would copy more of the library.
- **Reading the browser's caret on every key**: the caret has not moved yet when the key arrives.

## Consequences
- A second click within the same moment can still be undone by the timer. It was not seen.

## References
- docs/adr/0882-*, apps/web/src/lib/undoCap.ts (3147: another thing the library undoes)
