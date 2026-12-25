# 2766. Tokens get the people they need by name, and the handwriting setting counts for them

- Status: Accepted
- Date: 2026-12-25

## Context
A connection limited to one page tree could read the name and email of every member of the workspace. "Agents can read
handwriting" was off by default, but a personal API token read it anyway.

## Decision
- No bearer request gets another person's email: `GET /workspaces/:id/members` answers `email: ""` for others. The caller's
  own is there.
- A connection limited to a page tree gets the people of that tree: who wrote there, who is in its person cells and
  mentions, who comments, and the caller. Person cells still name people; a person outside the tree can be set by an id or
  email the caller already knows.
- `GET /workspaces/:id/member-candidates` (search among people one could invite) is for browser sessions.
- With the handwriting setting off, ink routes answer 403 `AGENT_INK_OFF` to every bearer request.

## Alternatives
- **Masked emails.** `k***@example.com` with a name is an email for anyone who knows the company.

## Consequences
- **Breaks** scripts that read emails from the members list with a token, or ink while the setting is off. The setting is
  in the workspace settings.

## References
- apps/server/src/memberReach.ts, apps/server/src/tokenPolicy.ts, apps/server/src/agentReach.db.test.ts
- 1200, 2146
