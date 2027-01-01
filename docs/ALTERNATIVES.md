# Self-hosted Notion alternatives with an MCP server

한국어: [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md).

This comparison is for you if you want something like Notion, with the data on your own computer or your team's server, and AI agents such as Claude
Code, Codex or Cursor connected to it. It covers eight tools you can host yourself. We read each project's official documentation, repository and
price page on 31 December 2026, and every cell links to its source. For apps, offline use, imports, page permissions and diagrams, see [COMPARISON.md](COMPARISON.md), which
compares five of the eight in more detail.

Two things first. This page is written by the developer of Inkling, one of the eight. Also, Inkling is the only one we have run. We checked the
others from their official documents without installing them, so you will find no opinions here about speed or ease of use.

With all of these tools, you run a server and open it in a browser or an app. Your notes are stored on the computer or server where you installed it. If you connect an AI, what it reads is sent
to the company that provides that AI.

## Short answer

- **AI can read and write over MCP in the free self-hosted version:** Inkling, Outline, Qotion, salt.md, tela
- **AI can only read:** AFFiNE. You have to turn on its AI features, and the writing tools are only in development versions.
- **MCP needs a license:** Docmost, AppFlowy. Since 31 December, Docmost offers a [free license for up to two members](https://github.com/docmost/docmost/releases/tag/v0.99.0).
- **Notion-style databases are free and AI can work with them:** Inkling, Qotion, salt.md
- **Simplest to install:** salt.md. It is a single binary and a SQLite file.
- **Around for longer, with far more users:** AFFiNE, AppFlowy, Outline, Docmost. That day they had 83,000, 81,000, 41,000 and 22,000 GitHub
  stars. Qotion, salt.md, tela and Inkling are small, young projects.

If you work alone on one computer, you may not need any of these. An app that stores local files, such as Obsidian, is much simpler.
[Connect AI to your notes](NOTES-MCP.md) explains how.

## MCP, license and what you have to run

| Project | Server license | MCP in the free self-hosted version | How the AI signs in | Databases in the free version | What you run |
|---|---|---|---|---|---|
| **AFFiNE** [0.27.5, 26 Dec](https://github.com/toeverything/AFFiNE/releases/tag/v0.27.5) | [MIT for most of it; the server has its own license](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE), which [exempts the Community Edition](https://github.com/toeverything/AFFiNE/blob/canary/packages/backend/server/LICENSE) | [Yes, with AI features on. Search and read; write tools only in development versions](https://affine.pro/mcp) | [A credential you make per client; no OAuth sign-in](https://affine.pro/mcp) | [Table, kanban, calendar](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts). [Agents cannot edit them](https://affine.pro/mcp) | [Server, PostgreSQL, Redis](https://docs.affine.pro/self-host-affine/) |
| **AppFlowy** [server 0.24.0, 30 Dec](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#release-notes) | [Commercial, closed source; the open-source server is archived](https://github.com/AppFlowy-IO/AppFlowy-Cloud#readme) | [No: needs a One, Team or Enterprise license](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docs/docker-compose.md#ai-apps-mcp) ([One is $6 a month](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing)) | [OAuth](https://github.com/AppFlowy-IO/AppFlowy-Web/blob/main/doc/MCP.md) | [Yes, with a kanban board](https://github.com/AppFlowy-IO/AppFlowy#readme) | [About a dozen containers, with PostgreSQL, Redis and MinIO](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docker-compose.yml) |
| **Docmost** [0.99.0, 31 Dec](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [AGPL-3.0, plus paid editions](https://docmost.com/docs/editions) | [Not without a license: Business or Enterprise](https://docmost.com/docs/user-guide/mcp), or the [free Starter license for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [OAuth or an API key](https://docmost.com/docs/user-guide/mcp) | ["Bases" are paid](https://github.com/docmost/docmost#paid-editions), or come with the [Starter license](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [App, PostgreSQL, Redis](https://docmost.com/docs/installation) |
| **Inkling** [0.47.1, 31 Dec](https://github.com/PROVE1352/inkling/blob/main/CHANGELOG.md) | [MIT, no paid edition](https://github.com/PROVE1352/inkling/blob/main/LICENSE) | [Yes, 50 tools, read and write](MCP.md#what-it-can-do-tools) | [OAuth](MCP.md#claude-code) or [a token](MCP.md#apps-that-cannot-sign-in-agent-connection-tokens) | [Table, board, flow, calendar, gallery, timeline, chart, form, list](GUIDE.md#databases) | [App and PostgreSQL](../deploy/DEPLOY.md) |
| **Outline** [1.14.1, 22 Dec](https://github.com/outline/outline/releases/tag/v1.14.1) | [BSL 1.1: not for running a competing hosted service; becomes Apache 2.0 on 2030-12-22](https://github.com/outline/outline/blob/main/LICENSE) | [Yes: the guide gives `/mcp` on your own address](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL), [read and write](https://github.com/outline/outline/tree/main/server/mcp/tools). The [price page](https://www.getoutline.com/pricing) lists MCP only for the cloud plans | [OAuth or an API key](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) | [Not found in the guide; data attributes on documents are paid](https://docs.getoutline.com/s/guide/doc/data-attributes-8nPrT7b6Qa) | [App, PostgreSQL, Redis](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) and [a sign-in provider or mail server; no passwords](https://docs.getoutline.com/s/hosting/doc/authentication-7ViKRmRY5o) |
| **Qotion** [0.0.2, 29 Dec](https://github.com/fastestdevalive/qotion/releases/tag/v0.0.2) | [MIT](https://github.com/fastestdevalive/qotion/blob/main/LICENSE) | [Yes, read and write](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [OAuth or an API token](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [Table, board, calendar, list](https://github.com/fastestdevalive/qotion#features) | [App and PostgreSQL](https://github.com/fastestdevalive/qotion#architecture) |
| **salt.md** [1.1.11, 12 Dec](https://github.com/saltmd/salt.md/releases/tag/v1.1.11) | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/main/LICENSE) | [Yes, 33 tools, read and write](https://salt.md/wiki/mcp-tools/) | [OAuth or a token](https://salt.md/wiki/agent-access/) | [Table, board, list, gallery, calendar, timeline, form](https://salt.md/wiki/views/) | [A single binary and a SQLite file](https://salt.md/wiki/self-hosting/) |
| **tela** [0.12.6, 21 Dec](https://github.com/zcag/tela/releases/tag/v0.12.6) | [AGPL-3.0, plus a paid edition for single sign-on, audit and SCIM](https://github.com/zcag/tela/blob/main/docs/licensing.md) | [Yes, read and write](https://github.com/zcag/tela#connect-your-agents-mcp) | [A token; OAuth after setting up WorkOS](https://github.com/zcag/tela#auth-mcp-oauth--federated-sign-in-optional) | [Spreadsheet pages, not databases; it points to Notion for those](https://telawiki.com/compare/notion/) | [Several containers, with PostgreSQL and pgvector](https://github.com/zcag/tela/blob/main/deploy/docker-compose.yml) |

## AppFlowy, Qotion and tela: moving in, apps, limits

[COMPARISON.md](COMPARISON.md) does not cover these three, so the remaining details are here.

| Project | Editing at the same time | Import from Notion | Dedicated apps | Limits of the free version |
|---|---|---|---|---|
| **AppFlowy** | [Yes](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) | Not confirmed | [Desktop, Android, iOS](https://github.com/AppFlowy-IO/AppFlowy#user-installation), [with a paid self-hosted plan](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing) | [One user and three guests](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) |
| **Qotion** | [Yes](https://github.com/fastestdevalive/qotion#features) | [Yes, a page through your AI app](https://github.com/fastestdevalive/qotion#quick-start) or [a database from the command line](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/import.md) | Not confirmed; [the web app has a phone layout](https://github.com/fastestdevalive/qotion#screenshots) | [Second release; its authors say to expect rough edges](https://github.com/fastestdevalive/qotion/blob/main/CHANGELOG.md) |
| **tela** | [Yes](https://github.com/zcag/tela#why-tela) | [Markdown folders; its guide does not name Notion](https://github.com/zcag/tela/blob/main/backend/internal/api/import_guide.md) | Not confirmed | [Single sign-on, audit and SCIM need a key](https://github.com/zcag/tela/blob/main/docs/licensing.md) |

Two more tools limit the number of people. The free self-hosted AFFiNE allows [10 people per workspace](https://docs.affine.pro/self-host-affine/features/basic-user-quota), and
Docmost's free Starter license covers two members.

"Not confirmed" means we could not find out from the official documents whether it is supported. It does not mean the feature is missing.

**Obsidian and Anytype** often come up in the same searches, but neither is a central server that a team signs in to. Obsidian stores
[Markdown files in a folder on your computer](https://obsidian.md/help/data-storage). Anytype is an app you install on your computer, and you
[can host its sync server yourself](https://github.com/anyproto/any-sync-dockercompose). Its
[MCP server](https://github.com/anyproto/anytype-mcp) is a separate program that talks to the app.

## What Inkling does not have

- It has no desktop or mobile app, and it requires PostgreSQL. salt.md needs only one binary and one file. See
  [Where Inkling is weaker](COMPARISON.md#where-inkling-is-weaker) for more.
- It can run only one server process. Outline has official documentation for [scaling horizontally](https://docs.getoutline.com/s/hosting/doc/horizontal-scaling-hkfU5Stao7).
- It supports sign-in with OpenID Connect but not SAML, LDAP or SCIM. Docmost supports [all three in its paid editions](https://github.com/docmost/docmost#paid-editions).
- It has no built-in AI model. The agents you connect do the writing and summarizing.
- There is no company behind it and no paid support. It is a young project with few users.

Inkling is designed for several people whose AI agents write in the same notes. An agent edits one section
[based on the version it read](MCP.md#guide-for-agents), it can leave changes [as suggestions](GUIDE.md#reviewing-what-agents-suggest) for you to
choose from, and agents divide tasks [on a shared board](SHARED-BOARD.md). If nobody else's AI will write in your notes, these features matter less and another
tool may suit you better.

## Which one for what

- **You work alone on one computer:** an app that uses local files is simpler. See [Connect AI to your notes](NOTES-MCP.md).
- **A small team that wants as little upkeep as possible:** salt.md
- **A company wiki for several departments:** Outline or Docmost. With three or more people, you need to buy a license to connect AI to Docmost.
- **Documents and whiteboards in one place:** AFFiNE
- **Documentation from your Git repositories:** tela's [Atlas](https://github.com/zcag/tela#why-tela)
- **Several people, each with their own AI, in the same pages and databases:** Inkling, Qotion or salt.md. Give all three the same task and compare.

## Before you decide

The tables cannot tell you these four things. A trial installation takes only a few minutes per tool.

1. Connect your AI, have it list its tools, and check that it can actually call them.
2. Sign in with a second account and check that this person's AI cannot see your private pages.
3. Have two AI agents edit the same paragraph at the same time, and look at the result.
4. Make a backup and restore it somewhere else.

If something here is wrong or out of date, please [open an issue](https://github.com/PROVE1352/inkling/issues) with a link to the source and we will fix it.
