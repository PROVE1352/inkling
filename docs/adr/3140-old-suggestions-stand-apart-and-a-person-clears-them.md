# 3140. Old suggestions stand apart, and a person clears them

- Status: Accepted (adds to [1862](1862-team-agents-board.md) and [3101](3101-the-board-of-team-agents-is-read-by-person-then-agent.md))
- Date: 2026-12-27

## Context
Suggestions of agents stayed open for weeks. The one who is asked gets a notification once; after that a suggestion is seen on its page and on the board of
team agents. The board put the newest first and showed four per agent, so the old ones were behind "more", each row only led to a page, and there each had to be
rejected by itself. One on a page in the trash was counted and shown as "A page you cannot open": nobody could decide on it, so it never went away.

## Decision
- What has waited longer than two weeks (`OLD_SUGGESTION_DAYS`) on a page the reader sees is one closed line under the totals of the board, and is taken out of the
  lists of the agents. Opened, it lists page, section, who, when, and whether the text was changed since the agent read it or the section is gone.
- Several can be chosen and rejected at once, after a question. Nothing is chosen at first. Accepting stays on the page, next to the text.
- A row the reader may not decide on says so and cannot be chosen. The screen rejects one after the other through the route of a single suggestion: there is one
  place that asks for the right, and what was decided meanwhile is passed over.
- The list (`GET /workspaces/:id/old-suggestions`) is for browser sessions of members. The board only carries the number.
- A suggestion on a page in the trash is not counted and not listed. When the page comes back, it waits again. One on a page the reader cannot
  see is counted all the same, or the number would say when somebody throws a private page away.
- The list holds the 100 oldest and says how many more there are.

## Alternatives considered
- **Reject or withdraw by itself after some time**: a suggestion is work somebody may still want, and silence is no answer.
- **A route that rejects many**: a second place to get the right wrong, for lists of a few dozen at most.
- **Compare every open suggestion with its text on the board**: the board is read every 30 seconds; the list only when it is opened.

## Consequences
- A suggestion on a page of somebody else that the reader cannot open stays in the list of its agent, without a name, as before.
- Rejecting many sends its agent one result each, as rejecting them one by one does.
