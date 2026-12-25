# 2783. PDF export loads the whole page first

- Status: Accepted
- Date: 2026-12-25
- Amends: 0307 (print), 2106 (the wait for diagrams), 2122 (what a printed result shows)

## Context
Charts and query results load when they come on screen. Exporting right after opening a page printed empty boxes for everything further down
(KNOWN-ISSUES DBVIEW-6), and a chart that waits to be scrolled into view before it animates printed without its bars.

## Decision
- From the click on **Export as PDF** until the dialog is done, "printing" is a state (`lib/printing.ts`). Charts and query blocks load as
  if they were on screen, and carry `data-print-pending` until they have something to show.
- The dialog opens when nothing on the page carries that mark, after at most 10 s (diagrams keep their 4 s). After 0.4 s a line says what
  it waits for. A second click does nothing meanwhile, and leaving the page cancels it.
- Charts are drawn again for paper: at once, without animation, in the light palette.
- Without a connection a paused request is not waited for.

## Consequences
- A page with many queries sends them all when it is exported.
- The browser's own ⌘P cannot be held back: it prints what is loaded, as before.
- PDF previews and plugin blocks still print only if they were on screen.

## Alternatives considered
- **Scrolling through the page before printing**: moves the reader's place and still guesses how long to wait.
