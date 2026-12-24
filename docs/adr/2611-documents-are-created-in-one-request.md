# 2611. A document is created in one request and one transaction

- Status: Accepted
- Date: 2026-12-24

## Context
`create_page` made documents through the file import route: upload a `.md`, then `PATCH` the page when the title had
characters a file name cannot hold or when it was to be private. So a private page was created in the shared section,
with its body, and moved a moment later. Members could see it in between, the change log kept a shared `page_added` and a
visibility change, webhooks of 0.28 could pick it up, and when the second request failed (a 429) the page stayed shared
and the agent was only told that the call failed. The import route is also limited as a bulk job: 20 a minute, and
two at a time per person, so three `create_page` calls at once could fail with a message about imports.

## Decision
- `POST /api/workspaces/:id/documents { title, markdown?, parentId?, scope? }` creates one document. The page row
  (section, exact title, client name) and its body are written in one transaction after the Markdown was converted. A
  conversion that fails leaves nothing. `create_page` calls it once.
- Under a parent the parent's section applies; `scope: 'private'` with a parent is 400.
- `importMarkdown` uses the same function (`createMarkdownPage`), so a single-file import is one transaction too.
- **Limits**: 60 a minute, counted apart from imports. Bodies up to 1 MiB, what the other body writes accept, take no
  heavy-job slot; larger ones (up to 1,000,000 characters) wait for one like an import (docs/adr/1240-*).
- A failure after the commit (labelling the change-log row with the client) is logged and does not fail the request.

## Alternatives
- **`scope=private` on the import route.** Closes the leak, but keeps the file-name title and the import limits.
- **`markdown` on `POST /pages`.** That route is open to guests and serves the web app; its body limit would have to
  grow for everyone.

## References
- apps/server/src/routes/exportImport.ts, apps/server/src/md/importer.ts (`createMarkdownPage`), apps/server/src/mcp.ts
