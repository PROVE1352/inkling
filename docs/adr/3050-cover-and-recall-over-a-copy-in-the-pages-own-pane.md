# 3050. Cover and recall: the page as it is read, over a copy

- Status: Accepted
- Date: 2026-12-25

## Context
Before an exam people go through their notes and try to say the important words before they read them. The important words
are already marked: bold by the person or by an agent that wrote the summary, or highlighted. Cards made by hand would be a
second copy of the page to keep up to date.

## Decision
- **"Cover and recall"** in Page tools and in the palette (`page.recall`, no default key), on documents that have something
  to cover (ADR 3052). Whoever can read the page can use it: locked pages and guests too. Nothing is stored and there is no
  setting.
- **A copy, never the editor.** `lib/recall.ts` clones the page's column (title, properties, text) and puts the cells in the
  clone. ProseMirror watches its own DOM and could take a cell for an edit. The clone has no ids, links, tooltips, handlers
  or editable parts; pictures get their size and canvases their pixels; previews of PDF files are left out.
- **In the page's own pane**, not full screen: the same column width, the same type, the block that was at the top of the
  screen at the same height. The live page stays mounted under it with `visibility: hidden`, set from outside the editor by
  one attribute on the pane. It keeps its size and its scroll position, so leaving gives back the page where it was.
- **Leaving**: Done, Esc, or the browser's Back (one history entry of its own, removed again by the other two). Opening
  another page ends it as well.
- **Keys**: → and ← go to the next and the previous cell, starting from what is on screen; Space or Enter shows and covers.
  They work while the focus is in the mode or nowhere, not in the sidebar or in a dialog over it.
- **Folds**: a closed toggle stays closed, because a toggle is often a question with its answer inside. It opens with its
  arrow or when the keys reach a cell in it. Sections folded at a heading are open.

## Alternatives
- *Decorations in the live editor*: nothing to copy, but everybody's cursor, typing and undo go on around the cells, and a
  covered word would still be in the DOM of an editable page, in reach of copy and find.
- *The presentation's slides (ADR 1843)*: the place on the page and the look of the page are what one remembers.
- *Return to the last place read in the mode*: possible; the page's own place was kept because nothing else has to move.

## Consequences
- What the clone cannot do is not there: links do not open and nothing in a chart, a view or a button can be pressed. What
  loads or changes by itself is copied again (ADR 3054).
- Ink is seen in pen mode only, here as on the page: it lies at a fixed distance from the top of the page, and the lines of
  the copy can break elsewhere. Pen mode started before goes on when the mode ends.
- Public links do not offer it: it is an item of the app's page menu.
- 1,000 paragraphs with 960 cells: 250 ms from the press to the first frame on a Mac, about 1 s with the CPU slowed four
  times; scrolling as in the editor (16.7 ms per frame, 95th percentile 18.6 ms).
