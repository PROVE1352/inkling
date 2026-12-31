# 3053. An edit while recalling waits for the reader

- Status: Accepted
- Date: 2026-12-25

## Context
Someone else, or an agent, may edit the page while it is being recalled. The copy (ADR 3050) does not follow by itself.

## Decision
The copy stays as it is, and a line at the bottom says that the page was edited, with "Update". Update makes a new copy with
the same block at the top; cells that were shown stay shown when their block and their text are the same. If nothing is left
to cover, the mode ends and says so. The edit itself goes on under it as always: the live editor receives it, and it is there
when the mode ends.

## Alternatives
- *Follow every edit*: text moves under the finger, and an agent that writes a page would restart the mode every second.
- *Say nothing*: one would learn from a text that has been corrected since.

## Consequences
- The line also comes when the page finishes loading its latest state after the mode was opened.
