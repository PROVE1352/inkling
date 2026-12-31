# 3073. The answer goes to the connection that asked

- Status: Accepted
- Date: 2026-12-25

## Context
A person's reply to their own agent reached no inbox (the actor is left out), and `catch_up` called both the question and the answer
"you".

## Decision
- An answer is an event of its own (`question_answer`) with `connection` set to the one that asked, as for a hand-off (1863). Only
  its `inbox` and `catch_up` list it, as `reply (answer) → this connection`, with the thread, the whole answer as it is now and the
  question. The person's other agents do not get it.
- The connection is checked when the answer is written. When it is gone, blocked, or its range no longer has the page, the answer stays
  with the person: quietly in the bell, and in the inbox of whichever agent they use next. An answer that was not yet acknowledged
  falls to the person when the connection goes away later (1863).
- When somebody else answered, the agent reads "answered by another person: <name>", and the person asked gets one bell item instead of the
  usual one for a reply.
- An answer is never dropped by a subscription level or the hourly cap. The person who wrote it is not told of it.
- `catch_up` prints "you via Claude Code" for what an agent of the person wrote and "you" for the person. `list_comments` says outside the data block
  whether a question is answered, by whom and with which option, so that no comment can claim to be the answer.

## Consequences
- An agent that has ended does not read its inbox. The next session of the same connection does.
- A page hidden from AI after the question keeps its answer from the agent until it is shown again.

## References
- apps/server/src/notify/engine.ts, apps/server/src/routes/inbox.ts, apps/server/src/catchUp.ts, apps/server/src/mcpTools/inboxTools.ts
- 1003, 1863, 2576, 2761
