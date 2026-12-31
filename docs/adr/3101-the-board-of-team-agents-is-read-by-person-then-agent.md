# 3101. The board of team agents is read by person, then agent

- Status: Accepted (changes the look of [1862](1862-team-agents-board.md), not its data)
- Date: 2026-12-25

## Context
Several people each run an agent that directs others. The board listed all claims of a person, then all suggestions, then
all connections, in blue links: which worker had what, and under which agent, had to be put together by the reader.

## Decision
- A person, the agents of that person, and under each agent: the suggestions that wait for a person, what its workers have
  in hand (worker, row or section, time left), what it did today. The reader's own agents come first.
- A worker is named once for its rows. Agents with nothing to say are one line of names. Six claims and four suggestions
  are shown, the rest on request, so that the next person is on the same screen. On a very wide window two people stand
  side by side.
- What can be done to a row is in the menu at its end. "Give back" is "Free it for others".

## Consequences
- Two connections of one person with the same app name are one agent here, as in the data (page_changes carry the name);
  the number of connections is said.
