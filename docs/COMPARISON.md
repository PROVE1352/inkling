# Comparison with other self-hosted apps

한국어: [COMPARISON.ko.md](COMPARISON.ko.md).

Inkling next to four apps that also run on your own server: salt.md, Docmost, AFFiNE and Outline. The maker of Inkling
wrote this page, so check what matters to you at the source. Every cell about another app links to its official site or
repository, read on 2026-12-25. The versions were salt.md 1.1.11, Docmost 0.98.2 and its main branch at `b2157ae`,
AFFiNE 0.27.4 and Outline 1.14.1. The Inkling column is about 0.29. A dash means we did not find it confirmed at an official
source, not that the app lacks it.

If something is wrong or out of date, please open an issue.

## Where Inkling is weaker

- One person makes it, it is still at 0.x and few people use it.
- There are no native apps. AFFiNE has them for five systems, Outline for macOS and Windows, and salt.md has a desktop window for macOS and Linux.
- Offline you can only open and edit pages you opened before on that device. You cannot make a page, open a database or a canvas, or search. AFFiNE's desktop app keeps your documents on the device.
- It needs PostgreSQL. salt.md is one program with one SQLite file.
- It imports fewer formats: no Confluence and no Word files. Outline takes Word files, and Confluence with a license. Docmost takes both in its paid editions.
- Whiteboards are not its centre. A canvas holds cards and lines in the JSON Canvas format; it cannot be put on a public link.
- The interface is in two languages.
- It is tested mostly in Chrome.

## Side by side

| | Inkling | salt.md | Docmost | AFFiNE | Outline |
|---|---|---|---|---|---|
| License | [MIT](../LICENSE), no paid edition | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/v1.1.11/LICENSE) | [AGPL-3.0, with paid features under their own license](https://github.com/docmost/docmost/blob/b2157ae/README.md#license) | [MIT; the server code has an enterprise license](https://github.com/toeverything/AFFiNE/blob/v0.27.4/LICENSE), and the [Community Edition is free to host](https://github.com/toeverything/AFFiNE/blob/v0.27.4/README.md#self-host) | [BSL 1.1, Apache 2.0 from 2030-12-22](https://github.com/outline/outline/blob/v1.14.1/LICENSE) |
| What you run | App and PostgreSQL, one process | [One program, one SQLite file](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#under-the-hood) | [App, PostgreSQL, Redis](https://github.com/docmost/docmost/blob/b2157ae/docker-compose.yml) | [App, PostgreSQL with pgvector, Redis](https://github.com/toeverything/AFFiNE/blob/v0.27.4/.docker/selfhost/compose.yml) | [App, PostgreSQL, Redis and a sign-in provider](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) |
| Native apps | None; installs from the browser | [A desktop window for macOS and Linux](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/desktop-app.md); installs from the browser | – | [Windows, macOS, Linux, iOS, Android](https://affine.pro/download) | [macOS, Windows](https://www.getoutline.com/download) |
| Without a connection | Open and edit pages opened before on the device ([details](GUIDE.md#working-offline)) | [The app opens, without your pages](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/interface.md#installed-as-an-app) | – | [The desktop app keeps documents on the device and works without internet](https://affine.pro/download) | – |
| Database views | Table, board, calendar, gallery, timeline, chart, form, list | [Table, board, list, gallery, calendar, timeline, form](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#a-whole-workspace) | [Table, kanban, calendar, timeline (paid)](https://github.com/docmost/docmost/blob/b2157ae/README.md#paid-editions) | [Table, kanban, calendar](https://github.com/toeverything/AFFiNE/blob/v0.27.4/blocksuite/affine/blocks/database/src/views/index.ts) | – |
| Links between pages | `[[`, backlinks, graph | [`@` or `[[`](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md), [backlinks, graph](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md) | [`@` mentions](https://github.com/docmost/docmost/blob/b2157ae/README.md#features), [backlinks](https://github.com/docmost/docmost/blob/b2157ae/apps/client/src/features/page-details/components/backlinks-list.tsx) | [`@` or `[[`](https://github.com/toeverything/AFFiNE/blob/v0.27.4/blocksuite/affine/widgets/linked-doc/src/widget.ts), [backlinks](https://github.com/toeverything/AFFiNE/blob/v0.27.4/packages/frontend/i18n/src/resources/en.json) | [`[[`](https://github.com/outline/outline/blob/v1.14.1/app/editor/extensions/DocumentMenu.tsx), [backlinks](https://github.com/outline/outline/blob/v1.14.1/app/scenes/Document/components/References.tsx) |
| Whiteboard and diagrams | Canvas in the [JSON Canvas](https://jsoncanvas.org) format, Mermaid | [Mermaid](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md) | [Excalidraw, draw.io, Mermaid](https://github.com/docmost/docmost/blob/b2157ae/README.md#features) | [Documents and whiteboards are one](https://github.com/toeverything/AFFiNE/blob/v0.27.4/README.md) | [Mermaid](https://github.com/outline/outline/blob/v1.14.1/shared/editor/extensions/Mermaid.ts), [diagrams.net](https://github.com/outline/outline/blob/v1.14.1/plugins/diagrams/plugin.json) |
| MCP server | Reads and writes, free | [Reads and writes, free](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#people-and-agents-in-the-same-place) | [Reads and writes, with a Business or Enterprise license](https://docmost.com/docs/user-guide/mcp) | [Reads and searches; the writing tools are only in canary builds](https://github.com/toeverything/AFFiNE/blob/v0.27.4/packages/backend/server/src/plugins/copilot/mcp/provider.ts) | [Reads and writes](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Limits you can set for AI | Per connection: read-only, some workspaces, one page tree. Per page: hidden, read only, add at the end, suggest, edit ([details](GUIDE.md#what-the-ai-can-see)) | [Per connection: read-only, some workspaces. Per workspace: no agents, or only signed-in ones](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/agent-access.md) | [Per connection: read-only. MCP on or off for the workspace](https://docmost.com/docs/user-guide/mcp) | – | [MCP on or off for the workspace](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Access for one page | View, comment, edit or full, for members and guests | [Per workspace, not per page](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/permissions.md) | [Paid](https://github.com/docmost/docmost/blob/b2157ae/README.md#paid-editions) | [Reader, commenter, editor, manager](https://github.com/toeverything/AFFiNE/blob/v0.27.4/packages/backend/server/src/models/common/role.ts) | [Read, or read and write](https://github.com/outline/outline/blob/v1.14.1/server/policies/document.ts) |
| Import | Notion zip, Markdown, CSV, Excel | [Notion zip (without its images), Markdown, CSV](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/import-export.md) | [Notion, Markdown, HTML](https://docmost.com/docs/user-guide/import-export); [Confluence, Word, PDF paid](https://github.com/docmost/docmost/blob/b2157ae/README.md#paid-editions) | [Notion and Obsidian (both experimental), Markdown](https://github.com/toeverything/AFFiNE/blob/v0.27.4/packages/frontend/i18n/src/resources/en.json) | [Notion, Word, HTML, Markdown](https://docs.getoutline.com/s/guide/doc/import-data-D2ZvLqz411); [Confluence with a license when self-hosted](https://docs.getoutline.com/s/hosting/doc/business-enterprise-rv0715NxO3) |
| Interface languages | 2 | [5](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md#language-and-time) | [More than 12](https://github.com/docmost/docmost/blob/b2157ae/README.md#features) | – | [27](https://github.com/outline/outline/blob/v1.14.1/shared/i18n/index.ts) |

## Which one to look at

- **salt.md** if you want the least to run, and access per workspace is enough.
- **Docmost** if you want a wiki with many formats to import and will pay for databases and MCP.
- **AFFiNE** if the whiteboard is the centre of your work, or you want apps on every device that keep your documents.
- **Outline** if you want a team knowledge base with desktop apps and already have a sign-in provider.
- **Inkling** if people and their AI agents write in the same pages and you want to set, page by page, what AI may do.

For notes you keep alone and offline, look at [Joplin](https://github.com/laurent22/joplin) or
[Trilium](https://github.com/TriliumNext/Trilium) too.
