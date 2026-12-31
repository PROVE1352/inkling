# 3127. A tab asks rarely only while it is promised to be told

- Status: Accepted
- Date: 2026-12-27

## Context
Asking less is safe only if the message comes. Servers and tabs of different versions meet, lines drop, a server may be set up in a way that
cannot tell, and a message can get lost.

## Decision
- The server promises it: `{t:'live', k:[kinds]}` on each connection, after the first look that covers it. When its looks fail for 10 s it
  takes the promise back (`k: []`). A tab that heard no promise, or whose line is down, asks as often as before. So an old server, an old
  tab, a proxy that lets no socket through and `SINGLE_INSTANCE=0` need no rule of their own.
- With a promise a query is asked when a notice comes, and every 3 minutes for one that got lost.
- **What was written between the last answer and the promise is in no notice.** So a query keeps its usual pause until it was answered once
  more after the promise. After a line that dropped, everything is asked at once (spread over 1.5 s: after a restart all tabs come together).
- An answer that fails after a notice is asked for again after the usual pause, not after 3 minutes.
- Notices within 200 ms are one question, and the tabs of a team do not ask in the same instant (up to 300 ms apart). Comments and the
  bell are asked for in the instant the notice is heard, and once more for what followed: somebody waits for an answer there.
- An answer on its way when a notice comes is shown, then the question is asked again. It is not thrown away.
- A hidden tab asks when it is looked at. Only the bell goes on in the background, as before.
- A claim of a section that runs out is no change in the database: the tab knows the time and asks then.

## Consequences
- Tabs left open over an update behave as they did, and hear of comments and suggestions a little more often.
- The promise belongs to a connection: a page shown without one (a thread opened in the list of threads) asks as before.

## References
- apps/web/src/lib/liveNotices.ts, collabSocket.ts, api.ts, suggestionsApi.ts, sectionProvenanceApi.ts, laterApi.ts, components/AppLayout.tsx;
  liveNotices.test.ts
