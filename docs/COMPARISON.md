# Inkling compared with Docmost, AFFiNE, Outline and salt.md

한국어: [COMPARISON.ko.md](COMPARISON.ko.md).

This page compares five open source Notion alternatives that you run on your own computer or server: Inkling, salt.md, Docmost, AFFiNE and Outline.
It is written by the developer of Inkling, so please check what matters to you at the source. Every cell about another app links to its official site or
repository, checked again on 2026-12-31. The versions are salt.md 1.1.11, Docmost 0.99.0, AFFiNE 0.27.5, Outline 1.14.1 and
Inkling 0.47. A dash means we could not confirm it from an official source. It does not mean the app lacks the feature.

If something is wrong or out of date, please open an issue.

## Where Inkling is weaker

- It is a 0.x project by one developer and does not have many users yet.
- It has no native apps. AFFiNE has them for five operating systems, Outline for macOS and Windows, and salt.md has a desktop window for macOS and Linux.
- Offline, you can edit pages and canvases you have opened on that device and create new pages. You cannot open databases, create canvases or search. AFFiNE's desktop app stores documents on the device and works offline.
- It requires PostgreSQL. salt.md runs as a single binary with one SQLite file.
- It imports fewer formats, and not Confluence or Word files. Outline imports Word files, and Confluence with a license. Docmost supports both in its paid editions.
- It is not built around whiteboards. You place cards and lines on a canvas, which is saved in the JSON Canvas format and cannot be shared with a public link.
- The interface is available in only two languages.
- Most testing is done in Chrome.

## Side by side

| | Inkling | salt.md | Docmost | AFFiNE | Outline |
|---|---|---|---|---|---|
| License | [MIT](../LICENSE), no paid edition | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/v1.1.11/LICENSE) | [AGPL-3.0, with paid features under their own license](https://github.com/docmost/docmost/blob/v0.99.0/README.md#license); [free of charge for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [MIT; the server code has an enterprise license](https://github.com/toeverything/AFFiNE/blob/v0.27.5/LICENSE), and the [Community Edition is free to host](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md#self-host) | [BSL 1.1, Apache 2.0 from 2030-12-22](https://github.com/outline/outline/blob/v1.14.1/LICENSE) |
| What you run | App and PostgreSQL, one process | [A single binary, one SQLite file](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#under-the-hood) | [App, PostgreSQL, Redis](https://github.com/docmost/docmost/blob/v0.99.0/docker-compose.yml) | [App, PostgreSQL with pgvector, Redis](https://github.com/toeverything/AFFiNE/blob/v0.27.5/.docker/selfhost/compose.yml) | [App, PostgreSQL, Redis and an external sign-in provider](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) |
| Native apps | None; installs from the browser as a PWA | [A desktop window for macOS and Linux](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/desktop-app.md); installs from the browser | – | [Windows, macOS, Linux, iOS, Android](https://affine.pro/download) | [macOS, Windows](https://www.getoutline.com/download) |
| Offline use | Edit pages you have opened on the device, create new ones ([details](GUIDE.md#working-offline)) | [The app opens, but not your pages](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/interface.md#installed-as-an-app) | – | [The desktop app stores documents on the device and works offline](https://affine.pro/download) | – |
| Database views | Table, board, calendar, gallery, timeline, chart, form, list | [Table, board, list, gallery, calendar, timeline, form](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#a-whole-workspace) | [Table, kanban, calendar, timeline (paid)](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Table, kanban, calendar](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts) | – |
| Links between pages | `[[`, backlinks, graph | [`@` or `[[`](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md), [backlinks, graph](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md) | [`@` mentions](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features), [backlinks](https://github.com/docmost/docmost/blob/v0.99.0/apps/client/src/features/page-details/components/backlinks-list.tsx) | [`@` or `[[`](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/widgets/linked-doc/src/widget.ts), [backlinks](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [`[[`](https://github.com/outline/outline/blob/v1.14.1/app/editor/extensions/DocumentMenu.tsx), [backlinks](https://github.com/outline/outline/blob/v1.14.1/app/scenes/Document/components/References.tsx) |
| Whiteboard and diagrams | Canvas in the [JSON Canvas](https://jsoncanvas.org) format, Mermaid | [Mermaid](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/editor-blocks.md) | [Excalidraw, draw.io, Mermaid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | [Documents and whiteboards in one](https://github.com/toeverything/AFFiNE/blob/v0.27.5/README.md) | [Mermaid](https://github.com/outline/outline/blob/v1.14.1/shared/editor/extensions/Mermaid.ts), [diagrams.net](https://github.com/outline/outline/blob/v1.14.1/plugins/diagrams/plugin.json) |
| MCP server | Reads and writes, free | [Reads and writes, free](https://github.com/saltmd/salt.md/blob/v1.1.11/README.md#people-and-agents-in-the-same-place) | [Reads and writes, with a Business or Enterprise license](https://docmost.com/docs/user-guide/mcp) or the [free one for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [Reads and searches; the writing tools are only in canary builds](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/plugins/copilot/mcp/provider.ts) | [Reads and writes](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Access control for AI | Per connection: read-only, some workspaces, one page tree. Per page: hidden, read only, add at the end, suggest, edit ([details](GUIDE.md#what-the-ai-can-see)) | [Per connection: read-only, some workspaces. Per workspace: no agents, or only signed-in ones](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/agent-access.md) | [Per connection: read-only. For the workspace: MCP on or off, and which tools](https://docmost.com/docs/user-guide/mcp) | – | [MCP on or off for the workspace](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) |
| Permissions per page | View, comment, edit or full, for members and guests; or only for some roles ([details](GUIDE.md#pages-only-some-people-see)) | [Per workspace, not per page](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/permissions.md) | [Paid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Reader, commenter, editor, manager](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/backend/server/src/models/common/role.ts) | [Read, or read and write](https://github.com/outline/outline/blob/v1.14.1/server/policies/document.ts) |
| Import | Notion zip, Markdown, CSV, Excel | [Notion zip (without its images), Markdown, CSV](https://github.com/saltmd/salt.md/blob/v1.1.11/wiki/import-export.md) | [Notion, Markdown, HTML](https://docmost.com/docs/user-guide/import-export); [Confluence, Word, PDF paid](https://github.com/docmost/docmost/blob/v0.99.0/README.md#paid-editions) | [Notion and Obsidian (both experimental), Markdown](https://github.com/toeverything/AFFiNE/blob/v0.27.5/packages/frontend/i18n/src/resources/en.json) | [Notion, Word, HTML, Markdown](https://docs.getoutline.com/s/guide/doc/import-data-D2ZvLqz411); [Confluence with a license when self-hosted](https://docs.getoutline.com/s/hosting/doc/business-enterprise-rv0715NxO3) |
| Interface languages | 2 | [5](https://github.com/saltmd/salt.md/blob/v1.1.11/docs/what-it-does.md#language-and-time) | [12 or more](https://github.com/docmost/docmost/blob/v0.99.0/README.md#features) | – | [27](https://github.com/outline/outline/blob/v1.14.1/shared/i18n/index.ts) |

## Which one to look at

- **salt.md** if you want to keep the server as simple as possible and permissions per workspace are enough.
- **Docmost** if you need a wiki that imports many formats, and you can pay for databases and MCP or have at most two people.
- **AFFiNE** if whiteboards are at the centre of your work, or you want documents stored locally on each device.
- **Outline** if you want a team wiki with desktop apps and already use an external sign-in provider.
- **Inkling** if people and AI agents work together on the same pages and you want to set AI access page by page.

If you want notes for yourself that work offline, also look at [Joplin](https://github.com/laurent22/joplin) and
[Trilium](https://github.com/TriliumNext/Trilium).

## Questions and answers

We checked the facts about the other apps on their official pages on 2026-12-31.

**Which self-hosted Notion alternatives have a built-in MCP server?** All five in the table. In Inkling, salt.md and Outline,
agents can read and write. Docmost needs a Business or Enterprise license, or its free license for up to two members. The
released version of AFFiNE supports only reading and search; its writing tools are only in canary builds.
[ALTERNATIVES.md](ALTERNATIVES.md) compares eight tools on MCP, including AppFlowy, Qotion and tela.

**Will AI agents of several people overwrite each other in the same notes?** In Inkling, an agent edits one section, based on
the version it read. If someone has changed that section since, the write is refused and the agent gets the current text. In a
database, an agent claims a row before it works on it, and other agents cannot change the row during that time. People are never blocked. If something
an agent has read changes, its next response says so at the end. An agent that adds a goal also hears which other goals are in progress
([details](RECIPES.md#agent-task-board-splitting-a-large-task-across-agents)). We have not compared how the other apps handle this.

**Can I hide certain pages from AI?** In Inkling, you choose one level for each page: hidden, read only, add at the end, suggest or edit
([details](GUIDE.md#what-the-ai-can-see)). Inkling cannot take back what an AI has already read. In salt.md you set this per
workspace, and in Outline you turn MCP on or off for the workspace.

**Can I see what AI changed and undo it?** Inkling records each change with the person's name and the app's. You can undo one change, or
everything an agent changed on a page ([details](GUIDE.md#reverting-agent-edits)). For database rows, the
[history](GUIDE.md#change-history-of-rows) keeps both the old and the new value. Docmost marks page versions edited by AI
[since 0.99, in its paid editions](https://github.com/docmost/docmost/releases/tag/v0.99.0).

**Can I use Inkling instead of Obsidian?** Yes, if you are a team that works together in the browser. Inkling supports `[[links]]`, backlinks, a graph and canvases
in the JSON Canvas format, and imports a folder of Markdown files. Obsidian stores notes as
[Markdown files in a folder](https://obsidian.md/help/data-storage) on your device and needs no server. Inkling stores them in PostgreSQL and
exports Markdown. If you work alone, Obsidian is less work.

**Can I move from Notion?** Export from Notion as "Markdown & CSV" and upload the zip file as it is. Pages, databases, images and files come
with it, and you get a list of links that could not be found ([details](GUIDE.md#importing-from-notion)).

**Which app is best offline?** AFFiNE's desktop app stores documents on the device, so you can read and edit everything without internet. In
Inkling you can edit pages you have opened on that device and create new ones, but you cannot open databases or search.
