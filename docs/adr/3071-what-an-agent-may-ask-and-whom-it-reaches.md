# 3071. What an agent may ask, and whom it reaches

- Status: Accepted
- Date: 2026-12-25

## Context
A question rings a phone. A text that an agent read may want exactly that, and an agent in a loop can ask without end.

## Decision
- One question is one bell item (`agent_question`) and one push for each device, for **the person whose connection asks and nobody
  else**. The event has no actor, as for the suggestions of one's own agent (1534). Members the text names are told as
  for any comment of an agent (quietly, 1000).
- The title says "Question from your AI" and the name of the app, so that it does not look like a message of a person or of Inkling.
- It passes mute and the hourly caps, which would drop a question that work waits for. Its own limits take their place: **5
  open questions and 20 in 24 hours for each connection**, counted under a lock per connection. A deleted thread still counts for
  the day.
- A question that was answered or closed before its event was read (after a restart, say) sends nothing.
- No agent or token marks a question read (`/notifications/read`, `/threads/:id/read`, `/pages/:id/threads/read`): that would take it off the
  bell and hold back a push that has not gone out. Other items it reads as before.
- A question on a page its person can no longer see does not count as open: nobody could answer it to make room.
- Settings › Connections has "May ask me questions" for each connection (browser only).
- With options, a question that cannot be asked is refused and nothing is written. A comment that only names the person is posted, and the
  answer says that nobody was called and why.

| The connection or page | Question with options | Comment that names its person |
|---|---|---|
| suggest-only after flagged content (2040) | refused | posted, nobody called |
| questions turned off, 5 open, 20 today | refused | posted, nobody called |
| AI access "none" (2760), page not visible | not found | not found |
| AI access "read", lock with agents "read" | refused, like every comment | refused |
| AI access "suggest" or "append", lock with agents "comment" | asked | asked |
| private page | asked; a member it names learns nothing | asked |
| connection of a guest | not found (1253) | not found |
| read-only connection | refused, like every write | refused |

## Alternatives
- **Asking the owner of the page.** It is the connection's person who gave the work.
- **Posting a refused question without its options.** The agent would go on as if it had asked.

## Consequences
- A push of a question has a tag of its own, so two questions on one page both stay on the lock screen.
- Push is at least once (2222). A server that dies between sending and noting it sends again, under the same tag.

## References
- apps/server/src/questions.ts (`askRefusal`, `askLimit`), apps/server/src/notify/engine.ts, apps/server/src/push/payload.ts
- 1000, 1534, 2040, 2222, 2760
