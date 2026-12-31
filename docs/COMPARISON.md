# Inkling compared with Docmost, AFFiNE, Outline and salt.md

한국어: [COMPARISON.ko.md](COMPARISON.ko.md).

Inkling next to four other Notion alternatives that run on your own server: salt.md, Docmost, AFFiNE and Outline. The maker of Inkling
wrote this page, so check what matters to you at the source. Every cell about another app links to its official site or
repository, read again on 2026-12-31. The versions were salt.md 1.1.11, Docmost 0.99.0, AFFiNE 0.27.5 and
Outline 1.14.1. The Inkling column is about 0.47. A dash means we did not find it confirmed at an official
source, not that the app lacks it.

If something is wrong or out of date, please open an issue.

## Where Inkling is weaker

- One person makes it, it is still at 0.x and few people use it.
- There are no native apps. AFFiNE has them for five systems, Outline for macOS and Windows, and salt.md has a desktop window for macOS and Linux.
- Offline you can open and edit the pages and canvases you opened before on that device, and make new pages. You cannot open a database, make a canvas or search. AFFiNE's desktop app keeps your documents on the device.
- It needs PostgreSQL. salt.md is one program with one SQLite file.
- It imports fewer formats: no Confluence and no Word files. Outline takes Word files, and Confluence with a license. Docmost takes both in its paid editions.
- Whiteboards are not its centre. A canvas holds cards and lines in the JSON Canvas format; it cannot be put on a public link.
- The interface is in two languages.
- It is tested mostly in Chrome.

## Side by side

| | Inkling | salt.md | Docmost | AFFiNE | Outline |
|---|---|---|---|---|---|
| License | [MIT](../LICENSE), no paid edition | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/v1.1.11/LICENSE) | [AGPL-3.0, with paid features under their own license](https://github.com/docmost/docmost/blob/v0.99.0/README.md#license); [free of charge for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [MIT; the server code has an enterprise license](https://github.com/toeverything/AFFiNE/blob/v0.27.5/LICENSE), and the [Community Edition is free to host](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md#self-host) | [BSL 1.1, Apache 2.0 from 2030-12-22](https://github.com/outline/outline/blob/v1.14.1/LICENSE) |
| What you run | App and PostgreSQL, one process | [One program, one SQLite file](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#under-the-hood) | [App, PostgreSQL, Redis](https://github.com/docmost/docmost/blob/v0.99.0/docker-compose.yml) | [App, PostgreSQL with pgvector, Redis](https://github.com/toeverything/AFFiNE/blob/v0.27.5/.docker/selfhost/compose.yml) | [App, PostgreSQL, Redis and a sign-in provider](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) |
| Native apps | None; installs from the browser | [A desktop window for macOS and Linux](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/desktop-app.md); installs from the browser | – | [Windows, macOS, Linux, iOS, Android](https://affine.pro/download) | [macOS, Windows](https://www.getoutline.com/download) |
| Without a connection | Open and edit pages opened before on the device, make new ones ([details](GUIDE.md#working-offline)) | [The app opens, without your pages](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/interface.md#installed-as-an-app) | – | [The desktop app keeps documents on the device and works without internet](https://affine.pro/download) | – |
| Database views | Table, board, calendar, gallery, timeline, chart, form, list | [Table, board, list, gallery, calendar, timeline, form](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#a-whole-workspace) | [Table, kanban, calendar, timeline (paid)](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Table, kanban, calendar](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts) | – |
| Links between pages | `[[`, backlinks, graph | [`@` or `[[`](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md), [backlinks, graph](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md) | [`@` mentions](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features), [backlinks](https://github.com/docmost/docmost/blob/v0.99.0/apps/client/src/features/page-details/components/backlinks-list.tsx) | [`@` or `[[`](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/widgets/linked-doc/src/widget.ts), [backlinks](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [`[[`](https://github.com/outline/outline/blob/v1.14.1/app/editor/extensions/DocumentMenu.tsx), [backlinks](https://github.com/outline/outline/blob/v1.14.1/app/scenes/Document/components/References.tsx) |
| Whiteboard and diagrams | Canvas in the [JSON Canvas](https://jsoncanvas.org) format, Mermaid | [Mermaid](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md) | [Excalidraw, draw.io, Mermaid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | [Documents and whiteboards are one](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md) | [Mermaid](https://github.com/outline/outline/blob/v1.14.1/shared/editor/extensions/Mermaid.ts), [diagrams.net](https://github.com/outline/outline/blob/v1.14.1/plugins/diagrams/plugin.json) |
| MCP server | Reads and writes, free | [Reads and writes, free](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#people-and-agents-in-the-same-place) | [Reads and writes, with a Business or Enterprise license](https://docmost.com/docs/user-guide/mcp) or the [free one for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [Reads and searches; the writing tools are only in canary builds](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/plugins/copilot/mcp/provider.ts) | [Reads and writes](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Limits you can set for AI | Per connection: read-only, some workspaces, one page tree. Per page: hidden, read only, add at the end, suggest, edit ([details](GUIDE.md#what-the-ai-can-see)) | [Per connection: read-only, some workspaces. Per workspace: no agents, or only signed-in ones](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/agent-access.md) | [Per connection: read-only. For the workspace: MCP on or off, and which tools](https://docmost.com/docs/user-guide/mcp) | – | [MCP on or off for the workspace](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Access for one page | View, comment, edit or full, for members and guests; or only for some roles ([details](GUIDE.md#pages-only-some-people-see)) | [Per workspace, not per page](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/permissions.md) | [Paid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Reader, commenter, editor, manager](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/models/common/role.ts) | [Read, or read and write](https://github.com/outline/outline/blob/v1.14.1/server/policies/document.ts) |
| Import | Notion zip, Markdown, CSV, Excel | [Notion zip (without its images), Markdown, CSV](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/import-export.md) | [Notion, Markdown, HTML](https://docmost.com/docs/user-guide/import-export); [Confluence, Word, PDF paid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Notion and Obsidian (both experimental), Markdown](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [Notion, Word, HTML, Markdown](https://docs.getoutline.com/s/guide/doc/import-data-D2ZvLqz411); [Confluence with a license when self-hosted](https://docs.getoutline.com/s/hosting/doc/business-enterprise-rv0715NxO3) |
| Interface languages | 2 | [5](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md#language-and-time) | [More than 12](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | – | [27](https://github.com/outline/outline/blob/v1.14.1/shared/i18n/index.ts) |

## Which one to look at

- **salt.md** if you want the least to run, and access per workspace is enough.
- **Docmost** if you want a wiki with many formats to import, and will pay for databases and MCP or are at most two people.
- **AFFiNE** if the whiteboard is the centre of your work, or you want apps on every device that keep your documents.
- **Outline** if you want a team knowledge base with desktop apps and already have a sign-in provider.
- **Inkling** if people and their AI agents write in the same pages and you want to set, page by page, what AI may do.

For notes you keep alone and offline, look at [Joplin](https://github.com/laurent22/joplin) or
[Trilium](https://github.com/TriliumNext/Trilium) too.

## Questions and answers

What is said here about the other apps was read at their official pages on 2026-12-31.

**Which self-hosted Notion alternatives have an MCP server?** All five in the table. Through Inkling, salt.md and Outline
agents can read and write. Docmost does so with a Business or Enterprise license, or with a free license for up to two members. The
released AFFiNE server lets agents read and search; its writing tools are only in canary builds.
[ALTERNATIVES.md](ALTERNATIVES.md) compares eight on this point, with AppFlowy, Qotion and tela.

**What happens when the AI agents of several people work in the same notes?** In Inkling an agent changes one section, against
the version it read. If somebody changed that section since, nothing is written and the agent gets the current text. In a
database an agent claims a row, and other agents cannot write there while the claim lasts. People are never held up. If somebody
changes what an agent has read, the end of its next answer says so. An agent
that puts up a goal is told which others are in progress ([details](RECIPES.md#agent-task-board-splitting-a-large-task-across-agents)).
We have not compared how the other apps do this.

**Can I keep AI away from some pages?** In Inkling you choose for every page: hidden, read only, add at the end, suggest or edit
([details](GUIDE.md#what-the-ai-can-see)). It cannot take back what an AI has already read. salt.md decides this for a whole
workspace, and Outline turns MCP on or off for a workspace.

**Can I see what an AI changed, and take it back?** In Inkling a change is labelled with the person and the app. One change, or
everything an agent did on a page, can be reverted ([details](GUIDE.md#reverting-agent-edits)), and the
[history of a database row](GUIDE.md#change-history-of-rows) shows old and new values. Docmost marks the page versions that AI edited
[since 0.99, in its paid editions](https://github.com/docmost/docmost/releases/tag/v0.99.0).

**Is Inkling an alternative to Obsidian?** For a team that works in the browser, yes: it has `[[links]]`, backlinks, a graph and canvases
in the JSON Canvas format, and it takes a folder of Markdown files. Obsidian keeps notes as
[Markdown files in a folder](https://obsidian.md/help/data-storage) on your device and needs no server; Inkling keeps them in PostgreSQL and
exports Markdown. If you write alone, Obsidian is less to look after.

**Can I move my notes from Notion?** Export them from Notion as Markdown & CSV and upload the zip. Pages, databases, images and files come
along, and a report lists the links that were not found ([details](GUIDE.md#importing-from-notion)).

**Which one works best without a connection?** AFFiNE's desktop app keeps documents on the device and works fully offline. In
Inkling you can edit pages you opened before on that device and make new ones, but not open databases or search.
