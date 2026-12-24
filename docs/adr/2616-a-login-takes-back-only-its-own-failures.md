# 2616. A login takes back only its own failures from the IP counter

- Status: Accepted (changes the "success clears the IP counter" rule of ADR 0103)
- Date: 2026-12-24

## Context
A successful login reset the failure counter of the whole IP. Someone with one valid account could sign in
to it between guesses and never reach the IP ban while guessing other people's passwords (C-L2); only the
per-account backoff remained. Never resetting it would ban offices that share one address: ten people who
mistype within 15 minutes are ordinary there.

## Decision
- The IP counter is a list of the failures of the last window (time and account; at most
  `AUTH_GUARD_MAX_FAILURES`). Each failure is forgotten when it is a window old, instead of the whole count
  at the end of a fixed window.
- A success removes the failures **of the account that got in**, from that IP, and resets that account's own
  counter as before. Failures against other accounts, and failures without an account (reset requests, sign-up
  keys, tokens, OpenID Connect states), stay until they are a window old.
- Wrong two-step codes are the account's second-factor failures: only a right code takes them back.

## Alternatives considered
- **Reset the account only, let the count decay**: every typo of an office would count although its author got
  in a moment later.
- **Subtract one or halve on success**: an attacker's own logins would still pay for guesses.

## Consequences
- One address gets at most `AUTH_GUARD_MAX_FAILURES - 1` failed guesses at others per window, whatever else
  signs in from it.
- An address where ten failures in 15 minutes are never followed by a success of the same account is banned,
  also when other people signed in meanwhile. Trusted offices can be listed in `ALLOWLIST_IPS`.
- An OpenID Connect sign-in no longer clears anything from the IP counter.

## References
- apps/server/src/guard.ts (`recordFailure`, `recordSuccess`), apps/server/src/guardIpCounter.test.ts
