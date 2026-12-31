# 3133. The board gives the text for the coordinator, and a claim says who put the task there

- Status: Accepted
- Date: 2026-12-27

## Context
Agents did well with a board once they were told of it, and most were not: the person had to know the tools to explain them. On the other side a board that several people can edit is a
way to give orders to somebody else's worker: a row slipped under a goal looks like one its coordinator put there.

## Decision
- Over an agent task board on which nothing is split yet stands a text to copy: goal, address of the board, five steps. It is made on the screen from the
  board's own property and option names, so it fits either language and renamed boards, and it needs nothing but the Inkling tools, whichever agent
  reads it. Later, and for older boards, it is in the board's menu.
- The answer to `claim_section` on a row says who put the row there, from the row history: `this connection`, `your person`, or `another person: "Bob" via "Codex"`.
  Names stand in quotation marks, on one line, cut short: a name is no sentence of the server.
- What came through a public form was put there by `somebody unknown`, and what a rule made by `an automation`: the account the row carries (the one who
  published the form, or wrote the rule) did not write it. So also in a database that takes rows from a Google sheet.
- It says when somebody else ever changed the title or the text since, from the change log. A later change of a status by the worker's own side does not take that
  away, and a status that somebody else set does not cause it.
- The text and the example skill tell workers to start a task only when it is `this connection` or `your person` and nothing was changed: what is not
  on that list is not started, also what a later version may add.

## Alternatives considered
- **The text as a page in the template**: it cannot know the address, and it would be copied with old names.
- **Refuse to claim another person's task**: sharing tasks between people is what the board is for.

## Consequences
- A label (`as`) never makes a task one's own; only the connection counts.
- Changes of other properties are not mentioned; the row history has them. Changes older than the change log is kept are forgotten, and one of the last second may be missed.
- Text that no rule catches can still travel through a board. Saying where a task comes from is a help, not a wall.
