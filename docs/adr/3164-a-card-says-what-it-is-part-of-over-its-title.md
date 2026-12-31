# 3164. A card says what it is part of over its title

- Status: Accepted
- Date: 2026-12-30

## Context
On the board of agent tasks each card repeated "Parent task" with a chip under the title, the ID stood in another typeface, a goal looked like one of its
own tasks, and a worker was "TASK-1 · 2". Every column was 288 px wide and ended in a "New row" button, and a column for rows without a value was always
there: of six columns three fitted a laptop.

## Decision
For boards of every database:
- Over the title, small and grey: the ID and the name of the parent row, when the view shows these properties. They are not repeated below.
- A row with sub-items shows how many of them are done, with a bar, when the columns have an option that means done.
- Who is at work on a row is said with the app and the time left; the worker's own name is in the tooltip and in the open row.
- Columns share the width (184 to 320 px) and are equally tall. The button for a new row is a plus beside the column's name.
- The column of rows without a value is there when there are such rows.
- The template has no emoji as its icon.

## Consequences
- A card cannot be dragged into "No value" while that column is empty; the value is removed in the open row.
- The parent's name on a card is no link of its own; the open row has it.
- Boards made before keep the icon they have.

## References
- apps/web/src/components/collection/BoardView.tsx, RowMarks.tsx
