# 3224. An agent says which changes of rows it waits for

- Status: Accepted
- Date: 2027-01-01

## Context
An agent is told in its next answer when something it read was changed by somebody else (docs/adr/3200-* and after). In a database of numbers that move all the time it is told all the time, and a change of 0.1% costs it the same reading as one of 40%.

## Decision
- `query_rows` takes `tellIf`: `Amount 10%; Price 500; Status`. A number counts when it is that much, or that many percent, away from what the agent knows; any other property when it is not as the agent knows it. Without `tellIf` it is as before: every change.
- "What the agent knows" is the value it read, and after each notice the value it was told. So small steps add up: 4% and 4% and 4% are more than 10%.
- **A condition that is not understood as a whole is no condition**: an unknown property, a percentage of a text, two that are the same. The agent is told of every change and the answer says so. Half a condition would keep back what the agent thinks it hears of. People, links and computed properties are not taken for the same reason: the notice does not compare them.
- **Closing a task asks for everything.** The check just before an agent finishes (docs/adr/3181-*) does not know conditions: what it is about to call done was written from these rows.
- It holds for the rows of that answer and this worker, until they are read again, and lives in memory like the rest of what was read. At most 50 conditions for a worker, 10 properties each.
- No new tool. The descriptions of other arguments were shortened by as much, without a change of meaning.

## Consequences
- A server that starts again has forgotten what was read and with it the conditions.
- A deleted row and a changed title are told with every condition.

## References
- apps/server/src/tellIf.ts, basisMarks.ts, unseen.ts, mcpTools/collectionTools.ts
