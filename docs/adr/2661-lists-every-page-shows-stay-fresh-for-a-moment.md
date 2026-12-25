# 2661. Lists that every page shows are not asked for again on each page opening

- Status: Accepted
- Date: 2026-12-25

## Context
Opening another page sent 14 requests, opening it again 9. Four or five of them were the same for every page: the workspace
list, the page tree (twice, the first one cut off by the second) and the members. The app had them; React Query asks
again whenever a component that reads a list appears, and a page brings about twenty.

## Decision
- The workspace list and the members count as fresh for 30 seconds, the page tree for 10, a page's notification
  setting for 30. Nothing else changes: a change made in the app refetches at once whatever the age, the tree is polled
  every 20 seconds and read again whenever the window gets the focus.
- A page that the tree does not list (made a moment ago, opened from a link) makes the app ask once more before it says
  that the page does not exist. Before, it said so until the next poll.
- Signing in empties what the tab cached, as a logout does. A session can run out without a logout, and the next person
  must not see the last one's lists, not even until they are read again.
- **Not done: one request for a page's verification, provenance, size and suspicious sections.** It would save three
  requests the first time a page is opened (none when it is opened again; they are fresh for one to five minutes). It
  needs a fifth route with the permission rules of the other four, each with its own refresh. With the limit per person
  (ADR 2660) the number no longer matters enough.
- **Kept**: comments, suggestions and section marks are read on every opening. They are what others may have changed, and
  mostly answer 304.

## Measured
14 → 10 requests for a first opening, 9 → 4 for the next, 30–31 → 28 for a reload. See PERFORMANCE.md.

## Consequences
- A workspace someone else renamed, or a member someone else added, can show up to 30 seconds late while moving between
  pages. The server checks every right on every request, so what a list still shows gives no access.

## References
- apps/web/src/api.ts (`useWorkspaces`, `usePages`, `useMembers`, `useAskForMissingPage`, `signedIn`), pages/PageView.tsx
- Tests: apps/web/src/signedIn.test.ts
