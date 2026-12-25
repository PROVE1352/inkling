# 2790. A refresh whose answer was lost is not theft

- Status: Accepted
- Date: 2026-12-25

## Context
A refresh token works once. When a used one came back, the server took it for stolen and deleted the connection. A client
whose network drops while it renews (every hour) sends the same token again, so a person had to connect the app again in
the browser. RFC 9700 §4.14.2 and the OAuth 2.1 draft (§4.3.1) require the detection for public clients. It also saw only
the token right before the current one: one from two renewals ago was refused and the connection stayed.

## Decision
Say R0 was exchanged for R1 and the access token A1, and R0 comes again.
- **It is answered with a new pair only when** R0 is the token right before the current one, at most 60 seconds have passed
  since the exchange, and A1 was never used. Whoever got the answer uses A1; nobody did, so the answer was probably lost.
  Anything else deletes the connection.
- **This differs from the RFC on purpose.** Neither text has a grace period: read strictly, the first R0 that comes back
  revokes the token. We give that up for at most a minute, and only while the tokens it would protect have not been used.
- **The new pair replaces R1 and A1**, which stop working. The expiry stays that of the first exchange, so repeating R0 does
  not move the minute.
- **Every older token gives theft away, however many renewals later**, R1 among them: if a thief repeated R0 and took the
  new pair, the owner holds R1. Refresh tokens are now `ink_rt_<grant>.<random>.<signature>`, an HMAC under a key of the
  connection's own, so the server recognises any it issued without keeping them. Only a whole token does this. The grant id,
  the start of a token from a log, or a token of another connection does nothing.
- **The key is in `oauth_grants.token_prefix`**, which was empty for OAuth connections, so there is no migration. Whoever
  reads it from the database can end the connection, not use it: a renewal still needs the token behind `refresh_hash`.
- **The first use of each access token is recorded** in `last_used_at`, which was written at most once a minute. The write
  names the access token's hash, so a late request with the token before it does not count, and it is never earlier than
  the exchange, so a server clock that was set back does not make a used token look unused.
- Decisions are made on the locked grant row. The same token sent twice at the same moment: one wins, the other is refused,
  nothing is deleted (as before).

## Alternatives
- **Never delete within a minute**: a thief knows when the access token ends, spends R0 just before the owner does and uses
  A1. The owner's R0 arrives seconds later, is only refused, and the thief keeps the connection.
- **Hand out R1 again**: two parties can then hold the same tokens side by side, and nothing ever conflicts.
- **Sign with a key of the server**: `APP_SECRET_KEY` is optional, and a key per process does not survive a restart.
- **A shared secret inside the tokens instead of a signature**: the start of one old token would be enough to end a connection.
- **The family next to the hash in `prev_refresh_hash`**: 0.28 compares that column with the hash of a spent token, so after
  going back to it the detection would be off until each connection's next renewal.

## Consequences
- A stolen R0 works for up to a minute after its exchange if A1 has not been used. The thief then has an access token until
  the owner's client gets a 401 for A1 and presents R1. If that client starts a new sign-in instead, the thief's connection
  stays until someone disconnects it, as it already did when a thief renewed first.
- Two windows that share one refresh token without sharing the new one end the connection, now also when the second one slept
  through several renewals (it was only refused before).
- Tokens from before 0.29 are not signed: of those, only the one right before the current token is recognised.
- Going back to 0.28 works on the same rows, with its own rule (one token back, no second answer). Its tokens are not signed
  either; after the next update a connection keeps its key and signs again from its next renewal.

## References
- apps/server/src/oauthRefresh.ts, oauth.ts (`getBearerUser`), oauthRefresh.db.test.ts
