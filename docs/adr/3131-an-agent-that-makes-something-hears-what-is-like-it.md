# 3131. An agent that makes something hears what other runs made like it

- Status: Accepted
- Date: 2026-12-27

## Context
In our runs two coordinators of different people needed the same grades. With a shared table they found each other in seconds. Without one, both made
a table 6 seconds apart, did all ten branches twice, with two different limits, and neither noticed.

## Decision
- The answer of `create_collection`, `create_page` and `create_from_template` names at most two pages or databases that another run made in the last
  24 hours and that are like the new one: the titles share 60% of their letter pairs and have the same numbers (the notes of the 26th are not those of the 27th), or
  two databases share more than 60% of their property names, at least four.
- The answer of `create_rows` to a new goal names at most five other goals in progress in the workspace (whose, how much is left, like ones first), and
  how many decisions the board holds with the call that reads them.
- Said once, in that answer, to the one who made it. Workers get nothing; nothing is sent to anybody else. No tool, argument or description was added.
- **Only pages every member may see** (`openToAllCond`) that this connection sees too (`visibleTo`: range, pages hidden from AI). Not private pages. Not pages
  limited to roles either, even when the agent's person has the role: the agent may repeat a title where others read it. Nothing tells that something was
  left out. The number of decisions counts the same way.
- Titles are data: wrapped, on one line, cut to 80 characters. So are the names of people and apps: in quotation marks they cannot end, on one line, cut to 40.
- "Another run" is another person or another app, or the same with another task named by both. What people made by hand is not mentioned.

## Alternatives considered
- **Refuse the second one**: the likeness is a guess, and two similar tables can be right.
- **Tell the first one as well**: it is at work already; it would need a message to every coordinator.
- **Compare meaning (embeddings)**: optional on a server, and slower than the write itself.

## Consequences
- Two that are made in the same second both hear of the other, or one does; each reads after its own write.
- One more query for each page an agent makes. About 40 tokens, only when there is something.
- Two sessions of one person with the same app are one run unless they name tasks (`create_page` takes `as`, `create_collection` does not).
