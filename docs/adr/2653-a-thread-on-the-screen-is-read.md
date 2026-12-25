# 2653. A thread that was on the screen is read

- Status: Accepted
- Date: 2026-12-25
- Amends: 1412 (one read mark, two places)

## Context
Reading a thread in the page's comment panel left it unread in the bell and the Threads view (KNOWN-ISSUES THREADS-1).

## Decision
- A thread is read when the end of its last comment was in sight for 0.8 s in a tab that is in front. A closed panel section, a
  resolved thread behind its fold, a list scrolled away and a hidden tab do not count, and time in the background does not either
  (`lib/seenThreads.ts`). An opened row of the Threads view follows the same rule.
- `GET /pages/:id/thread-follows` adds `unread`: the threads of the page with a new reply (followed ones) or an unread bell item.
  Only these are sent.
- `POST /pages/:id/threads/read { threads: [{ threadId, lastCommentId }] }` takes a screenful in one request. Each thread is read **up
  to the comment that was shown**: a reply that arrived in between stays new, with its bell item. The mark never moves back.
- One visibility check for the page. Ids that are not threads of this page change nothing and are not reported.
- Every tab and device of the person hears of it through the inbox notice, the one that sent it too. The notice carries `read: true`, so
  only the bell and the thread lists are loaded again. A tab whose notice did not come loads them itself after 1.5 s.

## Consequences
- Reading is a person's: items handed to an agent connection stay in that agent's inbox (it uses `acked_at`), and only the copy a person
  asked for is read.
- A bell item can be written just after its thread was read (the outbox). The notice about it asks again, and the same comment is sent at
  most three times.
- `POST /threads/:id/read` stays for "Mark read" and Later: up to now.
- One reply seen live costs its reader 12 requests in the page panel and 11 in the Threads view, against 8 to 9 for a reply that is not
  seen (counted in the browser over 4.5 s; without the `read` flag it was 18 and 19).

## Alternatives considered
- **Reading everything when the panel opens**: the panel is open by default for many people, and long pages have threads far below.
- **"Read up to now" as in 1412**: loses a reply that arrives between drawing and sending.
