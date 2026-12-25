# 2840. The signup key stops resetting the password after 30 days

- Status: Accepted
- Date: 2026-12-25
- Amends: 0101 (a signup key works as a recovery code only if it was single-use)

## Context
A single-use signup key reset its person's password for as long as the account existed (0101). Whoever finds the old invite message
years later takes the account over, and nobody remembers that the message is a password.

## Decision
`signupKeyRecovers` (`accounts.ts`) decides, and `GET /admin/users` shows its answer as `signupKeyRecovery`. In this order, the key of 0101
1. works for an **admin** while no other admin can sign in, because then nobody could issue a code in the app. An admin of a sign-in
   service that is turned off (OpenID Connect, delegated) does not count;
2. does not work once the address is confirmed on a server that sends mail: "Forgot password" mails a code there;
3. works for 30 days after sign-up (`users.created_at`), and not after.

Losing an account is worse than an old key that still works, so each closed way was checked against what is left:

| Account | Key | Ways left |
|---|---|---|
| The only admin, with or without mail, however old | works | key; code by mail if on and confirmed; `reset-password.sh` |
| Mail on, address confirmed | off | code by mail; an admin's code or temporary password; script |
| Mail on, address not confirmed, up to 30 days | works | key; request to an admin; script |
| Mail on, address not confirmed, later | off | request to an admin; script |
| Mail off (confirmed or not), up to 30 days | works | key; request to an admin; script |
| Mail off, later | off | request to an admin; script |

The rows below the first are for accounts that an admin can help. A server with no admin at all has only the script left for them; it cannot
come about in the app, which refuses to remove or demote the last one. The exception is not for them, or everybody's old key would come
back the moment the admins became fewer.

A refused key gets the answer of a wrong code. The reset screen says the 30 days and points to "I don't have a code".

## Alternatives considered
- **30 days for everyone**: the only admin of a server without mail would need its console.
- **Mail first, then the other admins**: the only admin with a confirmed address would be locked out by a mail server that fails, and the
  request that goes to the admins instead would go to nobody.
- **Counting from `signup_keys.last_used_at`**: also set by a sign-up that failed and gave the key back; the account's own date is exact.
- **Clearing `users.signup_key`**: loses which key made which account in the admin screen, and cannot come back when mail is turned off.

## Trade-offs
- An address an admin marked as confirmed by hand may not exist. Its mail goes nowhere and the request does not reach the queue, so the
  person has to ask an admin directly.
- **The key of the only admin never ends, also on a server that sends mail.** Whoever has the old invitation can take that account over.
  Revoking the key ends it (Admin, signup keys), so does a second admin. When the admins
  come down to one (another was demoted, removed or left), the admin screen shows that person their own key, what is left without it (mail,
  or only the script), and a button that revokes it. It stays there rather than asking once, because the other admin may have left by themselves.

## Consequences
- Holds from the update on for accounts that already exist. Older clients see the ordinary `INVALID_RESET`.
- Tests: `account/passwordRecovery.db.test.ts` (no mail), `account/loginMail.db.test.ts` (mail).
