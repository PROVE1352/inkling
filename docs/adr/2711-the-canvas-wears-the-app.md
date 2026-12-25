# 2711. The canvas is drawn with the app's own surfaces and controls

- Status: Accepted
- Date: 2026-12-25

## Context
React Flow's defaults stood out: a darker sheet cut off under the title, square zoom buttons, a map with a thick frame in full
colours, a square selection box around round cards, emoji in the toolbar. Lines stopped short of the cards (they start at the
outer edge of the connection dot) and arrowheads were invisible (`color: undefined` draws them with `none`). Card text was off
centre: the connection points were flex siblings of the text. On a phone the toolbar broke into single letters.

## Decision
- `canvas.css` sets React Flow's variables to the app's colours; one `NodeFrame` draws every card type. The ring of a
  selected card follows its corners. Connection boxes end on the border, where the line starts; the dot is drawn across it.
- Zoom, fit and "hold still" are the app's buttons (`CanvasControls.tsx`). Fit never enlarges past 100%, and zoom goes down to 20%.
- The map is shown only while a card is outside the window, and not on phones.
- Short text sits in the middle of its card; longer text fills the card and reads from the left.
- On canvases the title is one line; "Add cover" and "Add icon" appear at its right end on hover instead of taking two rows.

## Consequences
- New React Flow parts need their colours in `canvas.css`; nothing in the documents changed.
