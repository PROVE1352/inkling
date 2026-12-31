# 3163. A result waits until its person has looked at it, and one key goes through what waits

- Status: Accepted (amends [3130](3130-a-run-is-a-goal-on-a-board.md))
- Date: 2026-12-30

## Context
"Team agents" put closed goals last and dropped them at midnight. Who gave a goal to an agent in the evening and came back in the morning did not
learn that it was done. Questions, stuck work and results also stood in different places of the screen, to be opened one after the other by hand.

## Decision
- **A closed goal of the reader's own agent is new until the reader opens its line**, also on the days after (as long as a run is shown at all: 7
  days). It stands after what asks and what is stuck, before what goes on. For everybody else it is a closed goal as before: a colleague's result is
  not their business to clear.
- It is new again when it is closed anew. An edit after the closing does not make it new. What the reader closed by hand is not new to them. When
  it was closed comes from the row history, or from the row's own time while that line is not written yet.
- **`run_seen` (person, row, when)**, written by `PUT /pages/:id/run-seen`, from the web app only. It is on the server, so that a phone and a computer
  agree. No answer tells anybody else who has looked at what, in line with [0953](0953-review-priority-freshness-model.md), which counts views of a page without names.
- At most the 15 latest are new at a time, so that they never push what goes on off the screen; the next follow as these are opened.
- Opened results keep their place until the screen is left: nothing jumps from under the pointer.
- **`N`, or the button "Next"**, opens the next thing that waits: questions to the reader, then the reader's own stuck runs, then new results; each once,
  then around again. It is an entry of the shortcut table (can be changed, silent while typing, works while a Korean layout is on).

## Alternatives considered
- **Kept in the browser**: the phone would show as new what was read at the desk.
- **Marked by opening the page**: it would cost a question to the database at every page that is opened, for a list few pages are on.
- **Columns with cards to drag** on this screen: the database's board is that already, and an order of one's own on each device
  would show a team different pictures of the same work.

## Consequences
- Two more small queries when the reader has closed goals, none otherwise.
- Right after the update, goals closed in the last 7 days are new once.

## References
- apps/server/src/agentRuns.ts, apps/web/src/lib/teamRuns.ts, pages/TeamAgentsView.tsx; agentRuns.db.test.ts, teamRuns.test.ts
