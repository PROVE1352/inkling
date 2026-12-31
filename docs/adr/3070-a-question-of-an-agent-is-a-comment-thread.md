# 3070. A question of an agent is a comment thread with options

- Status: Accepted
- Date: 2026-12-25

## Context
Agents asked 26 questions in our tests of agents working together, and no person got a notification of any of them. They
wrote a comment that named their person, and the engine tells nobody of what they did themselves: an agent acts as its
person. Nine of ten agents ended their work with "no notification was sent, please pass this on".

## Decision
- `add_comment` takes `options` (1 to 4, up to 40 characters each). A comment with options, or one that names the person the
  agent acts for, **asks** that person. No new tool.
- The question is the first comment of a thread, on the page and section it is about, where teammates and other agents read it
  next to the text. The answer is a reply.
- `comment_questions` (migration 0075) has one row for each question: the thread, whose connection asked, the options, the
  members it names, and the comment that answered. There is no state column. Open means: no answer, the thread is there and not
  resolved. Deleting the answer opens the question again, and resolving the thread closes it without an answer.
- A page without text has no block to comment on, and most rows of a database are such pages. A comment of an agent there is on
  the page as a whole (`blockId` = `page`), also one that asks nothing.
- A question starts a thread. A reply that names the person does not ask again; the tool says to start a new thread.

## Alternatives
- **Two columns on `comments`.** The daily limit (3071) has to count questions whose thread was deleted, and who may answer
  (3072) needs a list. Both would sit on every comment.
- **A `question` notification without a thread.** The question and its answer would not be where the work is.
- **An `ask_person` tool.** About 180 tokens for every connection; `options` costs about 20.

## References
- apps/server/src/questions.ts, apps/server/src/routes/comments.ts, apps/server/src/mcpTools/commentTools.ts
- 1006, 1412, 2912
