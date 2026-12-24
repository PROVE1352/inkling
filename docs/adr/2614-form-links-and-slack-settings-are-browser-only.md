# 2614. Public form links and Slack settings are browser-only

- Status: Accepted
- Date: 2026-12-24

## Context
Settings that send content out of Inkling or open it to the web are refused for every bearer token (docs/adr/1204-*):
public page links, webhooks, Notion. The public link of a form (docs/adr/1821-*) and the Slack app (docs/adr/1800-*)
belong to the same kind, and the Slack routes were documented as "session cookie", but neither was in the table, so a
personal API token of an owner or admin could use them. MCP connections never could.

## Decision
`SESSION_ONLY` (`tokenPolicy.ts`) now lists turning a form's link on and off, every `/workspaces/:id/slack` route, and
`/slack/link/preview` and `/confirm`, which tie an outside account to the person. Reading whether a form is public stays
open, like `GET /pages/:id/share`. Requests from Slack itself are signed, carry no token and are not affected.

## Consequences
- A script that published forms or changed the Slack app with an API token gets 403. `inklingctl` and the documented
  examples use none of these routes.

## References
- apps/server/src/tokenPolicy.ts
