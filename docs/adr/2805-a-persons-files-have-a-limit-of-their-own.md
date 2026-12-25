# 2805. A person's files have a request limit of their own

- Status: Accepted
- Date: 2026-12-25
- Amends: 2660 (what counts towards a person's 600 requests), 2800 (its requests count apart)

## Context
Since ADR 2800 a browser asks for every picture each time it shows it, and a PDF comes in parts. All of that counted towards the
person's 600 requests a minute: reloading a page of 30 pictures a few times, or opening one PDF with its pages far apart, used
them up, and then the app itself was refused and the screen stayed empty.

## Decision
- `GET /files/:id` has a counter of its own for a person in the browser: 3,000 a minute, all sessions and devices together
  (`config.personLimit`, `requestLimit.ts`). Files no longer use up what the app needs, nor the other way round.
- Everything else is as in 2660: an API token or AI connection spends its own 300 (files included), a request without a valid
  session counts at its address, and the credential is checked before a person is charged. The answer past the limit is the same
  429 with `Retry-After`.
- 3,000 is 100 views of a page of 30 pictures.

## Alternatives considered
- No limit for files: each request is a sign-in lookup, a permission check and a file read, so one account could keep the server
  busy.
- A larger limit for everything: the app's 600 stop a runaway tab, and files would still compete with it.
- An ordinary limit of the route (`rateLimit`): API tokens would get a second budget for files, and an address without a session
  too.

## Consequences
- One person can cause up to 3,600 requests a minute in the browser instead of 600.
- Past 3,000 pictures stay empty until the minute is over, while the app goes on working. A PDF preview waits and goes on.
