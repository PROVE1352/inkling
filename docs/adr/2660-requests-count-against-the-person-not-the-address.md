# 2660. Requests count against the person once their credential was checked, against the address before that

- Status: Accepted (replaces the "Rate limit" point of ADR 1201; the limits of routes without sign-in stay as they are)
- Date: 2026-12-25

## Context
The general limit was 300 requests a minute per address; only a personal API token had a count of its own. One person
moving between pages sent 14 requests for each and 31 for a reload, so ten people on one office network reached it by
working. AI connections counted there too, and a hosted assistant serves many people from the same few addresses. A
tool call counted twice or more: the call and every REST request it made inside.

The limit runs before the credential is looked up, so it could not know the person. Taking the cookie or token itself
as the key is no way out: a made-up one per request would be a fresh count each time. That had happened with
`Bearer ink_pat_…` (ADR 1201 as built: any token-shaped header had its own count) and with random cookies on the link
preview and web clipper routes. `POST /mcp` looked a token up before the limit ran, so made-up tokens there were not
limited at all, and `/%61pi/…` was taken for a static file.

## Decision
- **An owner is charged only by a request whose own credential was looked up and is theirs** (`credentialChecked`): the
  person for a browser session (every session and device together), the connection for an API token or an AI connection,
  the person's automations. A credential that is not valid any more costs its owner nothing.
- **Until then a request holds a place at its address** (IPv6 by /64). When the owner is charged, the place is given
  back. A request without a credential, with a wrong one, or on a route that never looks keeps it, so made-up credentials
  share the address's 300 with requests that carry none.
- **Whose a checked credential was is remembered** (`rateLimitKey.ts`): an HMAC of the credential (key made at boot) → its
  owner, for 15 minutes after the last check. It is a hint for two things. An owner who has used up a limit is refused
  before any query, and people at work need no place at their address, so they go on when someone else uses it up. Such a
  request holds one of 100 places of its owner instead; if it ends without a check, the address is charged after all, and
  with the 100 used up the owner's requests take a place at the address like a stranger's. The memory goes when a session,
  token or connection is deleted, but nothing depends on that being complete.
- **One reader of credentials** (`credentials.ts presentedCredential`) for the limit and for `requireUser`, so a
  request cannot be counted for one person and answered for another (a made-up bearer beside a real cookie, two cookies
  of one name, an unknown automation header).
- **The limits, per minute**: a person 600; an API token or AI connection 300 (as a token had); all connections of an
  account 1,200; an address 300 as before, with up to 1,200 requests at once whose credential is still being checked.
- **A tool call counts once**. The REST requests it makes inside have a ceiling of their own, 2,400 for an account. A
  JSON-RPC batch counts each of its messages.
- **Routes with their own limit**: the signed-in ones are counted the same way with a counter per route, so they are per
  person or connection too, from the first request on. Those without sign-in keep `addressKey` and their numbers. So do
  the two that take an invite code (`join`, `invite-preview`), as a code can be guessed with any account. An account's
  API tokens together end at the 1,200 there as well.
- Every answer of a counted route has `x-ratelimit-limit`, `-remaining` and `-reset`, a refusal too.
- Static files are recognised by the route Fastify resolved, not by the raw URL.
- The first refusal in a minute is logged once: `[limit] user:<id> reached 600 requests a minute`, or `grant:`,
  `token:`, `automation:`, `connections:`, `work:`, `address:`. Never a credential.

Failure bans (ADR 0103, 2616) are separate and unchanged. So are the limits of the collaboration socket, except that
its 30 connection attempts in 10 seconds are now counted by /64 for IPv6, as its open connections were.

## Where the numbers come from
Measured on 0.29 with a browser: opening a page 10 requests the first time and 4 when it is opened again (14 and 9
before ADR 2661), a reload 28, a page left open about 12 a minute. A page every two seconds for a whole minute is 300, so
600 leaves room for a second device. Ten people reloading at once are 280–310 requests with nobody known yet, 30 people
about 900: hence 1,200 waiting for their check. Everyday tool calls make one REST request inside, a few make two or
three: 2,400 is two for every call the account may make. Counting costs about 4 µs a request and 20,000 remembered
credentials a few MB.

## Alternatives considered
- **A higher number per address**: moves the point where an office is stopped and gives an attacker the same.
- **Look the credential up first, then limit**: every made-up cookie would cost a query with nothing in front.
- **A count per session**: signing in again would be a way to more, and the person is what an office shares.
- **Charge the remembered owner when the request arrives**: built first. A session or token that was revoked could then
  use up its person's requests for as long as it was remembered, on routes that look nothing up, and an API token sent to
  `/mcp`, where it is refused, was forgotten and got a fresh count on every address (found in review).
- **A signed session cookie that names its user**: known without memory, but every session would have to be issued again,
  and a stolen one would count against its person after it was revoked.
- **Settings for the numbers**: nobody has asked; the log line says when one is reached.

## Consequences
- One person's runaway script or tab stops that person (or that connection) and nobody else.
- Someone who uses up an address on purpose still delays, for the rest of that minute, people there whose credential was
  not checked in the last 15 minutes: sign-ins, first visits, everyone right after a restart. Before, everyone there
  was stopped.
- Requests that are never checked (`/api/version`, the sign-in settings, a sign-out) count towards the address also for
  people who are signed in: about three for a reload.
- One account can use up to 600 + 1,200 requests a minute besides the routes with their own limits.
- Counts are in memory of the one process, like before; a restart starts them again.
- New code that turns a credential into a user must call `credentialChecked` / `credentialRefused` (now `auth.ts
  identify` and `mcp.ts`), or its requests count by address.

## References
- apps/server/src/requestLimit.ts, rateLimitKey.ts, credentials.ts, auth.ts, mcp.ts
- Tests: apps/server/src/requestLimit.db.test.ts, rateLimitByAddress.db.test.ts, rateLimitByAddress.test.ts
