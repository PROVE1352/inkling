# 3215. What was set on the screen, as lines for the file

- Status: Accepted
- Date: 2026-12-31

## Context
A version before 0.47 does not read `server_settings`. Whoever goes back to one opens a sign-up that was closed on the screen, and loses every limit made there (3212).

## Decision
- **Settings file** on the admin screen shows everything that was set on the screen as `NAME=value`, to copy into `.env` before going back. Settings the file decides already are not repeated. A service that is turned off is left out, because its lines would turn it on.
- Of a secret there is only the name: `SMTP_PASS=`. It has to be filled in by hand.
- A line has to mean the same to `dotenv` and to Docker Compose, which both read this file: plain where nothing in it has a meaning; in single quotes, where neither replaces anything; text with a line break or a single quote in double quotes, where both read `\n`.
  Compose alone reads `$` and backslashes in double quotes, so a value that would need them there has no line but a comment with its name.
- It is the whole list, always, and not a button that says "going back": the server does not know that somebody is about to.

## Consequences
- Once the lines are in the file, the file wins, also after coming forward again: these settings are locked until the lines are emptied.
