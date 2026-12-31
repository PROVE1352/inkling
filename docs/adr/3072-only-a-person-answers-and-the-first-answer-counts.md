# 3072. Only a person answers, and the first answer counts

- Status: Accepted
- Date: 2026-12-25

## Context
Comments of an agent carry its person's id. Without a rule, another agent of the same person could answer the question,
rewrite the answer, or close the question before the person saw it.

## Decision
- **Who answers**: the person asked, and members the question names with `@`, from a browser session. A reply of anybody else, of a
  guest or of any agent is a remark, and the question stays open.
- An option is a button (`choice` in the comment request). The server writes the option that was asked as the reply, whatever text the client
  sent. A reply in words is an answer too.
- **The first answer counts.** One statement takes the row while it has no answer and writes the comment. A second press gets
  409 `QUESTION_ANSWERED` and writes nothing, also when two people press at the same time. A reply in words is always posted: it adds to
  the answer or corrects it, and goes to the same agent (3073).
- A press on a closed question gets 409 `QUESTION_CLOSED`. Words are posted.
- **An answer and the deletion of its thread take turns** on the question's row. The agent's delete looks again under that lock and is refused once
  there is an answer; an answer to a thread that is gone gets 404, and no reply is left without its thread.
- **An answer is a comment and nothing else.** No code reads what an option says, and no route takes an answer as a permission. Who
  picks "Publish the page" has written that in a thread; the agent can then do what it could do before.
- An agent cannot change or delete a comment in the thread of a question, and cannot open a closed one again. It may close its own
  question, or delete it while it has no answer. Other agents may close it once it is answered.

## Alternatives
- **Everybody who may comment answers.** Any member could press for the person, and a remark of a teammate would close the question.
- **The last answer counts.** The agent may have acted on the first one already.

## References
- apps/server/src/questions.ts (`mayAnswer`, `assertAgentMayChange`), apps/server/src/routes/comments.ts (`insertCommentWithEvents`)
- 1006, 2576
