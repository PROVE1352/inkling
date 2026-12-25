# 2844. Password hashes wait in one line

- Status: Accepted
- Date: 2026-12-25

## Context
An argon2 hash takes one of the four threads Node also reads files with, a processor core and 19 MB. The limits on sign-in count per
address, so many addresses at once could start any number of hashes: file reads waited behind them. Since 2842 an unknown
address costs a hash as well.

## Decision
- `inHashLine` (`hashGate.ts`) wraps `hashPassword` and `verifyPassword`: two at a time in the whole process, one on a machine with one or
  two cores. That leaves two threads of the pool for files.
- 64 more wait in order. After that the request is refused with 429 `RATE_LIMITED` and `Retry-After: 2`.
- From 32 waiting on, a network (IPv4 /24, IPv6 /48) that has 8 in the line gets no further place. The address is `req.ip`, as for the
  other limits, so `TRUST_PROXY` decides it.
- People who are signed in have 16 places of their own, 4 each, and go first: changing the password, confirming it, a link's password. Who they
  are is known from the session, which was checked before the hash.
- Setting a share link's password costs a hash too: 10 a minute per person, over all links. Changes without a password are not counted.
- The refusal comes before anything about the account is decided and does not count as a failed sign-in. A known and an unknown address
  get the same answer.
- Sign-up looks at its key, hashes, and only then spends the key, so a refusal leaves the key unused. A reset code stays usable too.
- A share link's password check passes the refusal on; it used to turn every error into "wrong password".

## Alternatives considered
- **A larger thread pool** (`UV_THREADPOOL_SIZE`): the hashes still take every core.
- **A line per address**: the addresses are what an attacker has many of.
- **8 per network from the start**: a school, an office, or a server that sees only its proxy's address is one network. With 8, ten requests
  of it at the same moment would fit (2 at work, 8 waiting); with the half that is open to anybody it is 34, and at 60 ms a hash the last one
  waits about a second. The older limit of 10 sign-ins a minute per address is reached first behind one address, so the line refuses nobody
  there who got in before. A network with several addresses, and link passwords, are what the 34 are for.

## Trade-offs
- Someone with addresses in five or more networks can still keep the line full, and then nobody signs in with a password until it stops.
  One network cannot any more. People who are signed in go on working, their password changes included.
- On a server that sees one address for everybody, the shares by network do nothing: the half of the line is what all of them have.

## Consequences
- Tests: `hashLine.test.ts` (who gets a place, and that every route passes its request), `account/loginMail.db.test.ts` (over HTTP),
  `shareLinks.db.test.ts` (link passwords).
