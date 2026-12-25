# 2843. Invite codes have 16 characters

- Status: Accepted
- Date: 2026-12-25
- Amends: 1110 (longer codes were left out to keep them typeable)

## Context
The database keeps the SHA-256 of an invite code (1110). Ten characters of a 31-letter alphabet are about 50 bits: someone with a leaked
database finds a code offline in about a day on one graphics card.

## Decision
New codes have 16 characters, about 79 bits, the same as a password reset code. Codes that exist keep their 10 characters and keep
working; "Regenerate" in the members panel, or removing a member, makes a long one.

## Alternatives considered
- **A keyed hash** (HMAC with `APP_SECRET_KEY`): servers without the key gain nothing, and changing the key would end every invite link.
- **More than 20 characters**: installed web apps refuse them (`joinWorkspaceSchema` allows 20).
- **Replacing the old codes at the update**: breaks links people have already sent.

## Consequences
- People open the link rather than type the code; typing 16 characters is as long as a reset code without its hyphens.
