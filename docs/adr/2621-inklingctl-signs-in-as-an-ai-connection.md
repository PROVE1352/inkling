# 2621. `inklingctl login` makes an AI connection in the browser

- Status: Accepted
- Date: 2026-12-24

## Context
`login` asked for email and password. The default should be what an agent needs ([2620](2620-inklingctl-ai-commands-go-through-mcp.md)), without breaking scripts that log a
person in.

## Decision
- **`login` = OAuth like Claude Code**: dynamic registration (`inklingctl`, or `--name`), PKCE S256, `state`, a redirect to a
  free port on 127.0.0.1, five minutes to answer. The person picks read or read and write and the range on the consent
  screen; `--read-only` asks for less. The address is always printed, and the consent screen's `curl` line finishes a login
  on a machine without a browser. An answer with another `state` is refused and the wait goes on.
- **`login --token`** takes `ink_agt_…` (AI) or `ink_pat_…` (person) from a prompt, a pipe or `INKLING_TOKEN`. A token as an
  argument is refused by every command and the message says to revoke it: it is in the shell history already.
- **The person's login** is `login --password`, and also what older scripts do: `--email`, `INKLING_EMAIL` or
  `INKLING_PASSWORD`, or two lines on a pipe. A pipe is looked at for half a second, because agent shells pass an open,
  empty stdin.
- **Renewal.** A refresh token works once, and using an old one again deletes the connection. Runs that happen at the same
  time take a lock file; the second one finds the token the first one saved. If the folder cannot be written, the refresh
  token is not spent. A lock left by a killed process is taken over (gone, a zombie, or silent for a minute).
- **The end is remembered.** After `invalid_grant` or a 401 that renewal does not cure, the secrets are deleted and later
  runs stop with exit code 3 without a request. Repeating a dead `ink_agt_` token would count towards the IP ban
  ([2062](2062-guessing-agent-tokens-at-mcp.md)).

## Alternatives
- **Device code flow**: the server has none, and the `curl` line covers machines without a browser.
- **The system keychain**: needs a dependency or a program per platform, and an agent's sandbox often cannot reach it.

## Consequences
- A script that pipes email and password later than half a second after the start gets the browser login. `--password` is
  explicit.
- `login` again makes a new connection; the old one stays in Settings › Connections until it is disconnected or expires.

## References
- apps/cli/src/ai/oauth.ts, apps/cli/src/ai/files.ts (`lock`), apps/cli/src/commands/login.ts
