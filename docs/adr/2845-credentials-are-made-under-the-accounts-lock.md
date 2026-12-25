# 2845. Credentials are made under the account's lock

- Status: Accepted
- Date: 2026-12-25
- Replaces: "No disconnect" in 1161

## Context
A password change deletes the sessions, tokens, connections and calendar link of the account. A request that was let in just before it
could still write a new one after the deletion:
- a sign-in with the old password: the insert compared the hash, but did not wait for a change that had not committed;
- an API token, an agent token, a calendar link, an OAuth code, a linked OpenID Connect sign-in, two-step verification switched on;
- without any race, an OAuth code approved before the change could be exchanged for a connection after it;
- a change with the old password, checked before a reset, was written over the reset's password.

## Decision
- The password change takes the account's row first (2841). Whatever makes a credential takes the same row `FOR SHARE` in its
  transaction, so it is either before the change, which deletes it, or after, where it is refused.
- `createSession` reads the hash under that lock. The rest calls `assertSessionLives`: lock, then look up the session in a statement of its
  own (one that waited would still see the deleted session). 401 when it is gone.
- `replacePassword` deletes `oauth_codes` too, and the exchange locks the account before it takes the code. `reset-password.sh` does the same
  deletion.
- `setPassword` takes `expectPasswordHash` for a change by the person: the hash that was checked must still be the stored one, else 400
  `INVALID_PASSWORD`.

### Connected sign-in services
Someone with a stolen session could connect an OpenID Connect account of their own and keep coming in after the password was reset.
- **Connecting asks again** (`account/reauth.ts`): the password, and the code when two-step verification is on. Wrong ones count as failed
  sign-ins.
- **Disconnecting** is in Settings › Account (`POST /auth/oidc/unlink`), with the same question. It signs out the other browsers, because a
  session does not say which sign-in made it. An account without a password here answers with a sign-in of the last ten minutes, as for deleting
  the account (2514), and cannot disconnect the configured service: `ONLY_SIGN_IN`.
- **A reset disconnects all of them** and says which: a reset code, the signup key, an admin's temporary password, `reset-password.sh`. The
  person sees the list before the sign-in screen; the admin sees it next to the temporary password. Slack accounts linked by hand go too.
- Changing the password with the old one keeps them: that person knows the password and can disconnect in the same screen.
- An OpenID Connect sign-in that is under way looks up its link under the account's lock (`createSession`, `holds`).

Disconnecting must not lock anybody out:

| Account | After a reset | After Disconnect |
|---|---|---|
| With a password here | the password just set; mail, admin, script as in 2840; connect again in Settings | the password just typed |
| With a password nobody remembers, used through the service | cannot disconnect by accident: a reset sets a new password first | refused without the password |
| Made by the service, no password here | cannot be reset (`DELEGATED_ACCOUNT`) | refused, unless it is an older service and the configured one is connected |

## Alternatives considered
- **Keep the links after a reset and ask**: whoever resets because of a break-in has to understand the question to be safe. Connecting again
  takes one minute, and nobody loses access.
- **Disconnect on every password change**: also punishes the routine change of someone who signs in with the service every day.

## Not covered on purpose
- Signing in with OpenID Connect or the delegated server does not depend on the password here; a session made just after a reset is a
  sign-in like one a second later.
- With `OIDC_LINK_EXISTING=1` the service connects by itself again at the next sign-in with the same, confirmed email address. That is the
  person's own address, not one an intruder chose.
- A Slack account matched by the same confirmed email address is matched again by its next command, so Settings lists it without a button.

## Consequences
- Sign-ins of one account do not wait for each other (`FOR SHARE`). They wait for a password change of that account, which takes milliseconds.
- A web app from before the update gets 400 `PASSWORD_REQUIRED` when it connects a service; reloading helps.
- `oidc.test.ts` covers connecting, disconnecting and resets; `slack/slack.db.test.ts` the Slack list.
- `account/passwordRaces.db.test.ts` holds a change open and runs each request against it, then mixes all of them with account deletion.
