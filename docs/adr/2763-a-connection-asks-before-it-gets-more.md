# 2763. A connection narrows its own access at once and asks for more

- Status: Accepted
- Date: 2026-12-25

## Context
Agents organize workspaces, so they should be able to hide a page they were told to hide. They must not be able to open
one because a text told them to.

## Decision
- `PUT /pages/:id/ai-access` by a connection applies when the result allows nothing new on any page. Otherwise nothing
  changes and a request is stored (202). One request per page and target is open; a newer one replaces it.
- The server judges by the result: the levels of all touched pages before and after, in the same transaction.
- A person answers in the browser. The change is checked again with that person's rights when they accept. The request shows where the
  page is, how many pages accepting would open and their names, and the answer carries a stamp of what was shown: when
  something else would open by then, nothing changes (409 `AI_ACCESS_CHANGED`) and the person sees the new list.
- After a no, the same page cannot be asked about again for 24 hours (403 `AI_REQUEST_REFUSED`), by any connection of that person.
- Narrowing: whoever may edit the page. Widening: whoever set the level, the owner of the page, owners and admins; for a
  private page its author.
- A connection that recently read flagged content (2040) can do neither.
- `page.ai_access`, `page.ai_access_requested` and `page.ai_access_decided` are in the audit log.

## Alternatives
- **Refusing to widen.** The person would have to be told in the chat which page and which menu.

## Consequences
- A connection cannot ask about a page it does not see: the id is unknown to it.

## References
- apps/server/src/aiAccess.ts, apps/server/src/routes/aiAccess.ts
- 2040, 2760
