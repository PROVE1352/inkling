# 3132. The task board holds decisions, has a review state, and starts empty

- Status: Accepted (changes the template of [2147](2147-agent-task-board-template-and-mcp-parameters.md))
- Date: 2026-12-27

## Context
Two runs on one board also have to agree on values ("grade A from 5.5%"). Such a value stood in a page or in one agent's head. Reviewers looked
for "Done" tasks and could not tell which had been looked at. And the example rows of the template would now count as somebody's goal.

## Decision
- The built-in board gains the status **Review**, the property **Decision**, and who edited a row last and when, which the server fills in.
- A decision is a row with a value in Decision and no status. It stands in the view "Decisions" and not among the tasks. A task somebody writes a decision into stays a
  task and is listed in both.
- No example rows. How to work is said by the text over the empty board (3133) and in docs/RECIPES.
- **Boards that exist are not changed.** Names of properties stay as they were (Assignee, Parent task), so instructions fit old and new boards.

## Alternatives considered
- **A second database for decisions**: agents would have to be told of two places.
- **A kind property** (task or decision): one more thing to fill in on every task.
- **Add the new parts to old boards**: people have changed them, and their agents' instructions name what is there.

## Consequences
- In an older board there is no place for decisions, and the answer to a new goal does not mention any.
- Renaming Decision is fine; it is found by its id.
