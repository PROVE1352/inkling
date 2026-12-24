# 2615. Only a 401 sends to the login screen

- Status: Accepted
- Date: 2026-12-24

## Context
The signed-in screens went to /login whenever `/api/auth/me` failed. A 429 (300 requests a minute per
address, shared by everyone behind one office address), a 5xx during a restart, or no connection without
device data all looked like being signed out, although the session was valid (AUTH-429).

## Decision
- `lib/authGate.ts` decides from the `useMe()` state for every screen that needs a person (RequireAuth, Home,
  invitations, OAuth consent, clipper, Slack link): **only a 401** goes to /login.
- The query keeps asking after a 429, a 5xx or no answer: at least `Retry-After` (plus up to 1 s, so the
  tabs behind one address do not return together), otherwise 1 s doubling to 30 s. React Query pauses the
  tries in a hidden tab and while the browser is offline.
- Until there is an answer, the screen says so and offers "Retry" (`AuthWait`). A failed refetch while
  someone is signed in changes nothing on screen. For another 4xx, which asking again will not change, the
  notice also links to the sign-in screen.
- The offline start (ADR 2202) is unchanged: the kept `me` is returned inside the query, before any retry.

## Alternatives considered
- **A few retries, then /login**: a `Retry-After` of up to a minute outlasts them, and the result is still wrong.
- **Leaving `/auth/me` out of the request limit**: does not cover 5xx or a dropped connection.

## Consequences
- With the server down and no device data, the app shows the notice instead of the sign-in form (which could
  not have signed anyone in). /login itself stays reachable.

## References
- apps/web/src/lib/authGate.ts, apps/web/src/components/AuthWait.tsx, apps/web/src/api.ts (`meQueryOptions`),
  apps/web/src/authGate.test.ts
