# 3174. The flow is drawn from the rows, and shows nothing the server does not know

- Status: Accepted
- Date: 2026-12-31

## Context
Several people let their agents work on one board. Columns by status do not show how the work hangs together: what is held up by what, and
where one more agent would help.

## Decision
- A view of the kind `flow`. A card stands one stage right of the last card before it; lines join them. Where cards stand is computed by a pure
  function (`planFlow`): stages by the longest way, order within a stage by sweeps that keep the fewest crossings, long lines with a place of their own in
  the stages they pass, heights near the middle of the neighbours. Groups that nothing joins stand under each other, tasks without an order below.
- A changed status moves no card; only a changed order or title does.
- A card says its title, how it stands, and who has it. Going on, can start, waits and blocked differ by the face of the card and one mark; red is for
  blocked only; done is quiet. A task an agent has claimed counts as going on ("Taken") while the claim lasts, also if its status still says to do.
- **Only what the server has written down is shown**: whose agent claimed the row and the time left, when a claim ended, who it is given to, when a
  row that is said to go on was last changed if nobody has it in hand, what a task waits for, the evidence. No figures or faces for agents, no "thinking",
  and nothing that moves by itself.
- Over a card, the ways to it and from it stay and the rest steps back. A line is pulled from the end of a card; a chosen line can be removed. Whoever has no
  mouse does the same in the row's property. On a phone the stages are lists and there are no lines.
- Drawn with plain elements and one SVG. `@xyflow/react`, which the canvas uses, brings zooming and a store of its own for what is here a list of
  places; the browser scrolls the picture, and "Fit all" makes it smaller.

## Consequences
- Cards cannot be put somewhere by hand.
- The property that says the order is the only one drawn; sub-items are not nested in the picture.
- An app from before 0.43 that is still open shows a flow view as a table.

## References
- apps/web/src/lib/flowLayout.ts, apps/web/src/components/flow, apps/web/src/components/collection/FlowView.tsx
