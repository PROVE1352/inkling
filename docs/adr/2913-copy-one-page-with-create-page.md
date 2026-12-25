# 2913. create_page copies one page (copyOf)

- Status: Accepted
- Date: 2026-12-25

## Context
To start this week's minutes from last week's, an agent read the whole page and wrote it again: the text twice through the model, and
blocks Markdown cannot hold were lost. A database had to be rebuilt property by property. The web app's Duplicate copies the page
with everything under it, which is more than was asked.

## Decision
- `create_page(copyOf=<page>, title=…)` copies one page inside its workspace: the body and icon, and of a database the properties, views and
  row templates without rows. It leaves out subpages, comments, access, locks, pins and links to the web.
- It is `POST /api/pages/:id/duplicate` with an optional body `{ title, subpages, parentId, scope, workspaceId }`. Without a body the
  route does what it did.
- The copy goes next to the original unless `parentId` or `private` is given. It needs the rights a new page there needs. A row copied to
  another place loses its cells: they belong to its database.
- A copy never has more readers by itself: a copy of a private page stays in the private section (for people too, as a move under a
  shared parent is refused), and a connection does not copy a page into a folder published to the web unless the original is in that folder,
  whatever its person's role (403 `PUBLISHED_FOLDER`).
- The injection flags of the sections are copied with them. Before, a duplicate of a flagged page had none, and the index did not add
  them later, because the text had not changed. An agent could have read the copy without the warning and without becoming
  suggest-only.

- With a storage limit, a copy needs room for all it copies: bodies, cells, properties, the settings of the views and row templates.
  Only bodies were counted before.

## Alternatives
- A tool of its own: about 130 tokens against 31.
- Copying rows and subpages on request. An agent can fill the tree without a person looking; Duplicate in the web app does it.
- Copying to another workspace. Members, files and links belong to the workspace.

## Consequences
- Pages made by duplicating now carry the client's name in `created_via` when a token made them.
- Copies made before this version have no flags. The server finds them once after the update (ADR 2914).
