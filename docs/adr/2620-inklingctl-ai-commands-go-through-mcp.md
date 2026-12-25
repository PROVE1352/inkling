# 2620. inklingctl's AI commands are MCP tool calls from an AI connection

- Status: Accepted
- Date: 2026-12-24
- Continues: [1203](1203-inklingctl-api-token-auth.md) (the person's credentials stay as decided there)

## Context
An agent with a shell can use a command instead of MCP tools. That saves the tool list in every session, and a file or
200 rows can go from the disk to the server without passing through the model. But inklingctl acted as the person: a
session cookie or a personal API token on the REST API. Agent edit policies, "suggestions only" locks, agent blocks,
claims, the suggest-only rule and the "via" label key on an agent connection ([2060](2060-agent-connection-tokens-are-hand-made-grants.md)),
so an agent using that login would pass every review by accident.

## Decision
- **AI commands send `tools/call` to `/mcp`** and nothing else. There is no REST route for them and no change to the
  server. What MCP refuses, records, limits or turns into a suggestion is therefore the same, in the same words. The
  server is stateless, so a command is one request without `initialize`.
- **They act as an AI connection**: one allowed in the browser ([2621](2621-inklingctl-signs-in-as-an-ai-connection.md)) or an agent connection token (`ink_agt_…`).
  A personal API token in `INKLING_TOKEN`, or only a person's saved login, ends with exit code 3 and one line that says
  why and what to run. The person's credential is never tried.
- **Two files.** The connection is in `~/.inkling/agent.json` (0600, folder 0700); `~/.inkling.json` stays the person's,
  in its old form. An older inklingctl rewrites `~/.inkling.json` with only the keys it knows, which would delete a
  connection kept there.
- **A credential belongs to a server address.** Connections are stored under it, `--server` picks another stored one, and
  redirects are not followed.
- `ls`, `push` and `status` work with both. Order: `INKLING_TOKEN` by its kind, the AI connection, the person's login;
  `--person` asks for the last. If both are saved for different servers, `ls` and `push` keep using the person's and say
  so: a cron job from before must not start writing to another server. `status` names who each group of commands acts as.
  `pull` and `sync` stay the person's.

## Alternatives
- **Agent tokens on the REST API.** Every agent rule would have to hold for every route a CLI might call; `/mcp` already is
  that surface.
- **Warn when a person's login is used.** The agent reads the warning, not the person.
- **One command per tool, generated.** 49 commands are the tool list again. `call <tool>` reaches the rest.

## Consequences
- Anything holding the person's `~/.inkling.json` can still act as the person. The separation stops accidents, not a
  hostile program under the same account.
- Usage per connection counts what the server sent. With `--out`, a whole table counts there although the model saw one line.

## References
- apps/cli/src/ai/store.ts, apps/cli/src/ai/mcp.ts, apps/cli/src/credential.ts, apps/server/src/cliAi.db.test.ts
