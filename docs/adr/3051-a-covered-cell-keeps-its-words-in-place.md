# 3051. A covered cell keeps its words in place and tells nobody

- Status: Accepted
- Date: 2026-12-25

## Context
Showing a cell must not move the text around it, also where an answer runs over two lines. A covered word must not come out
some other way: copy, a screen reader, find in page, a tooltip. And the width of a cell says how long the answer is; in
Korean "three letters" can be half the answer.

## Decision
- The words stay in the cell with `visibility: hidden`: the browser lays them out and paints, finds, reads and selects none
  of them. The cell paints a soft fill and a line under it on every line it runs over. Showing changes only the paint.
- **Screen reader**: the cell is a toggle button. Covered, its name is "Covered, 3 of 12". Shown, the name is its own text,
  which is also announced.
- **Copy**: covered cells are not selectable, and the copied text is written by us with `____` for each of them. There are
  no `title` and no `href` attributes in the copy.
- **Width**: an answer shorter than 9 em gets room at its end up to the next multiple of 3 em, and stays on one line. "이행"
  and "원자값" look the same. The room stays when the cell is shown; without it the text would move. Longer answers are as
  wide as they are. Where a line has no room for it (a narrow table column) there is none.
- **Fingers**: a tap up to 14 px beside a cell counts for the nearest one, since a line of text is lower than a finger.
- The fill changes at once, without an animation.

## Alternatives
- *Exact width*: the text keeps the line breaks it has in the editor, and every two-letter answer is recognised.
- *One width for all*: hides the length, but either the text moves on showing or long answers do not fit.
- *Taking the words out of the DOM*: no layout to keep the place with.

## Consequences
- Lines can break elsewhere than in the editor, by about one letter per cell. This happens once, on opening, and the block
  at the top of the screen keeps its place.
- Somebody who opens the browser's developer tools can read the answers. This is a study aid, not a test.
