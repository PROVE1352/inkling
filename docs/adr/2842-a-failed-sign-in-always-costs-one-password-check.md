# 2842. A failed sign-in always costs one password check

- Status: Accepted
- Date: 2026-12-25
- Amends: 2512 (only sign-in IDs spent the check)

## Context
In email mode an unknown address was refused at once while a known one took an argon2 check, so the time of the answer told which
addresses have an account. "Send the verification mail again" with an address and a password did the same.

## Decision
- Both routes run one argon2 check for an unknown address, and for an account that has no password here (OpenID Connect).
- The throwaway hash is made at boot, so the first unknown address is not slower than the rest. If making it fails, the next sign-in tries again.
- "Reset password" makes the same lookups for an unknown address, and "Forgot password" answers before it writes the request for the
  admins. A request that cannot be written is logged with the database's error code only.
- The test counts argon2 checks instead of timing them.

## Alternatives considered
- **A fixed minimum time per answer**: hides the difference only while the server is idle, and slows down everyone who mistypes.

## Consequences
- An unknown address now costs the server what a wrong password costs. The limits per address and the ban after failures hold for both.
- With delegated sign-in an unknown name is asked of the other server, whose answer takes its own time. That difference stays.
- Trial addresses are refused without a check: nobody signs in with them, and the refusal does not depend on whether the account exists.
