# 2841. One transaction spends the code, one lock sends the mail

- Status: Accepted
- Date: 2026-12-25

## Context
"Reset password" deleted the code in one transaction and changed the password in the next: a failure in between left the person with the
old password and no code. "Forgot password" and "Send again" looked for a recent mail and then issued a code, in two statements, so a
double click sent two mails (and two links that both worked).

The reset mail also never went out: `fmtMailDateTime` asked Intl for `dateStyle` and `timeZoneName` together, which throws, and the route
ignored the error. The same call is in the admin's mail with a reset code, invitations with an end date, page invitations and backup alerts.

## Decision
- `resetPasswordWithCode` checks the code, hashes the new password, then in one transaction locks the account row, deletes the code and
  changes the password. The account row comes first, as in `setPassword`, so two password changes cannot wait for each other. It is
  locked `FOR NO KEY UPDATE`, which lets a code be issued at the same time.
- `claimMailedResetCode` (5 minutes) and `claimVerifyToken` (1 minute) look and issue under a lock per account and return nothing when a
  mail went out recently. Issuing a verification link always takes that lock, so one link is valid at a time.
- `fmtMailDateTime` names its fields one by one. A reset mail that cannot be written or sent is logged (no address, no code) and the
  request goes to the admin queue, so nobody waits for a mail that is not coming.
- A code mailed on request replaces only earlier mailed codes. One an admin handed out stays valid: anyone can press "Forgot password"
  for any address.
- `TZ` values that Intl does not know (`KST-9`, `:Asia/Seoul`) write the time in UTC and say UTC, instead of throwing.
- The times are the database's, not the server's clock.

## Alternatives considered
- **Hashing inside the transaction**: holds the row lock and a connection for the length of an argon2 hash.
- **A unique index per account**: needs a migration, and the interval would still be a second statement.

## Consequences
- A mail that could not be sent still counts for the interval, as before.
