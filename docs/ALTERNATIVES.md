# Self-hosted Notion alternatives with an MCP server

한국어: [ALTERNATIVES.ko.md](ALTERNATIVES.ko.md).

You want something like Notion on your own server, and you want Claude, Cursor or another AI agent to read and write in it
over MCP. This page compares eight projects on that point. It was checked on 31 December 2026 against each project's own
documentation, repository or price page, and every cell links to where it comes from or says "Not confirmed". For five of the eight, [COMPARISON.md](COMPARISON.md) goes
into the rest: apps, working offline, imports, page permissions, diagrams.

Two things to know before you read on. The page is written by the maker of Inkling, one of the eight. And only Inkling was
run for it; the others were read about, not installed, so nothing here says how fast or how pleasant they are.

## Short answer

- **MCP that can read and write, in the free self-hosted version:** Inkling, Outline, Qotion, salt.md, tela.
- **MCP that only reads, unless you run a development version:** AFFiNE, with its AI features turned on.
- **MCP needs a license:** Docmost and AppFlowy. Docmost gives one away for [up to two members](https://github.com/docmost/docmost/releases/tag/v0.99.0), since 31 December.
- **Notion-style databases as well, free, and open to agents:** Inkling, Qotion, salt.md.
- **Least to run:** salt.md, one program with a SQLite file.
- **Around for longer and used by far more people:** AFFiNE, AppFlowy, Outline and Docmost (83,000, 81,000, 41,000 and 22,000
  GitHub stars on that day). Qotion, salt.md, tela and Inkling are small, young projects.

## MCP, license and what you have to run

| Project | License of the server | MCP in the free self-hosted version | How an agent signs in | Databases in the free version | What you run |
|---|---|---|---|---|---|
| **AFFiNE** [0.27.5, 26 Dec](https://github.com/toeverything/AFFiNE/releases/tag/v0.27.5) | [MIT for most of it; the server has its own license](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE), which [exempts the Community Edition](https://github.com/toeverything/AFFiNE/blob/canary/packages/backend/server/LICENSE) | [Yes, with AI features on. Search and read; write tools only in development versions](https://affine.pro/mcp) | [A credential you make per client; no OAuth sign-in](https://affine.pro/mcp) | [Table, kanban, calendar](https://github.com/toeverything/AFFiNE/blob/v0.27.5/blocksuite/affine/blocks/database/src/views/index.ts). [Agents cannot edit them](https://affine.pro/mcp) | [Server, PostgreSQL, Redis](https://docs.affine.pro/self-host-affine/) |
| **AppFlowy** [server 0.24.0, 30 Dec](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#release-notes) | [Commercial, closed source; the open-source server is archived](https://github.com/AppFlowy-IO/AppFlowy-Cloud#readme) | [No: needs a One, Team or Enterprise license](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docs/docker-compose.md#ai-apps-mcp) ([One is $6 a month](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing)) | [OAuth](https://github.com/AppFlowy-IO/AppFlowy-Web/blob/main/doc/MCP.md) | [Yes, with a kanban board](https://github.com/AppFlowy-IO/AppFlowy#readme) | [About a dozen containers, with PostgreSQL, Redis and MinIO](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial/blob/main/docker-compose.yml) |
| **Docmost** [0.99.0, 31 Dec](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [AGPL-3.0, plus paid editions](https://docmost.com/docs/editions) | [Not without a license: Business or Enterprise](https://docmost.com/docs/user-guide/mcp), or the [free Starter license for up to 2 members](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [OAuth or an API key](https://docmost.com/docs/user-guide/mcp) | ["Bases" are paid](https://github.com/docmost/docmost#paid-editions), or come with the [Starter license](https://github.com/docmost/docmost/releases/tag/v0.99.0) | [App, PostgreSQL, Redis](https://docmost.com/docs/installation) |
| **Inkling** [0.47.1, 31 Dec](https://github.com/PROVE1352/inkling/blob/main/CHANGELOG.md) | [MIT, no paid edition](https://github.com/PROVE1352/inkling/blob/main/LICENSE) | [Yes, 50 tools, read and write](MCP.md#what-it-can-do-tools) | [OAuth](MCP.md#claude-code) or [a token](MCP.md#apps-that-cannot-sign-in-agent-connection-tokens) | [Table, board, flow, calendar, gallery, timeline, chart, form, list](GUIDE.md#databases) | [App and PostgreSQL](../deploy/DEPLOY.md) |
| **Outline** [1.14.1, 22 Dec](https://github.com/outline/outline/releases/tag/v1.14.1) | [BSL 1.1: not for running a competing hosted service; becomes Apache 2.0 on 2030-12-22](https://github.com/outline/outline/blob/main/LICENSE) | [Yes: the guide gives `/mcp` on your own address](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL), [read and write](https://github.com/outline/outline/tree/main/server/mcp/tools). The [price page](https://www.getoutline.com/pricing) lists MCP only for the cloud plans | [OAuth or an API key](https://docs.getoutline.com/s/guide/doc/mcp-6j9jtENNKL) | [Not found in the guide; data attributes on documents are paid](https://docs.getoutline.com/s/guide/doc/data-attributes-8nPrT7b6Qa) | [App, PostgreSQL, Redis](https://docs.getoutline.com/s/hosting/doc/requirements-ULdYnwi4wG) and [a sign-in provider or mail server; no passwords](https://docs.getoutline.com/s/hosting/doc/authentication-7ViKRmRY5o) |
| **Qotion** [0.0.2, 29 Dec](https://github.com/fastestdevalive/qotion/releases/tag/v0.0.2) | [MIT](https://github.com/fastestdevalive/qotion/blob/main/LICENSE) | [Yes, read and write](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [OAuth or an API token](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/mcp.md) | [Table, board, calendar, list](https://github.com/fastestdevalive/qotion#features) | [App and PostgreSQL](https://github.com/fastestdevalive/qotion#architecture) |
| **salt.md** [1.1.11, 12 Dec](https://github.com/saltmd/salt.md/releases/tag/v1.1.11) | [AGPL-3.0](https://github.com/saltmd/salt.md/blob/main/LICENSE) | [Yes, 33 tools, read and write](https://salt.md/wiki/mcp-tools/) | [OAuth or a token](https://salt.md/wiki/agent-access/) | [Table, board, list, gallery, calendar, timeline, form](https://salt.md/wiki/views/) | [One program with a SQLite file](https://salt.md/wiki/self-hosting/) |
| **tela** [0.12.6, 21 Dec](https://github.com/zcag/tela/releases/tag/v0.12.6) | [AGPL-3.0, plus a paid edition for single sign-on, audit and SCIM](https://github.com/zcag/tela/blob/main/docs/licensing.md) | [Yes, read and write](https://github.com/zcag/tela#connect-your-agents-mcp) | [A token; OAuth after setting up WorkOS](https://github.com/zcag/tela#auth-mcp-oauth--federated-sign-in-optional) | [Spreadsheet pages, not databases; it points to Notion for those](https://telawiki.com/compare/notion/) | [Several containers, with PostgreSQL and pgvector](https://github.com/zcag/tela/blob/main/deploy/docker-compose.yml) |

## AppFlowy, Qotion and tela: moving in, apps, limits

These three are not in [COMPARISON.md](COMPARISON.md), so the rest of what we read about them is here.

| Project | Several people in one page | Import from Notion | Apps besides the browser | Limits of the free version |
|---|---|---|---|---|
| **AppFlowy** | [Yes](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) | Not confirmed | [Desktop, Android, iOS](https://github.com/AppFlowy-IO/AppFlowy#user-installation), [with a paid self-hosted plan](https://appflowy.com/docs/Self-hosted-Plans-and-Pricing) | [One user and three guests](https://github.com/AppFlowy-IO/AppFlowy-SelfHost-Commercial#appflowy-self-hosted-free-tier) |
| **Qotion** | [Yes](https://github.com/fastestdevalive/qotion#features) | [Yes, a page through your AI app](https://github.com/fastestdevalive/qotion#quick-start) or [a database from the command line](https://github.com/fastestdevalive/qotion/blob/main/docs/ops/import.md) | Not confirmed; [the web app has a phone layout](https://github.com/fastestdevalive/qotion#screenshots) | [Second release; its authors say to expect rough edges](https://github.com/fastestdevalive/qotion/blob/main/CHANGELOG.md) |
| **tela** | [Yes](https://github.com/zcag/tela#why-tela) | [Markdown folders; its guide does not name Notion](https://github.com/zcag/tela/blob/main/backend/internal/api/import_guide.md) | Not confirmed | [Single sign-on, audit and SCIM need a key](https://github.com/zcag/tela/blob/main/docs/licensing.md) |

Two more limits on the number of people: the free self-hosted AFFiNE has [10 seats per workspace](https://docs.affine.pro/self-host-affine/features/basic-user-quota), and
Docmost's free Starter license covers two members.

"Not confirmed" means that we found no statement either way in the project's own pages, not that it is missing.

**Obsidian and Anytype** come up in the same searches. Neither is a server your team signs in to. Obsidian keeps
[Markdown files in a folder on your computer](https://obsidian.md/help/data-storage), which suits one person well:
[NOTES-MCP.md](NOTES-MCP.md) has that route. Anytype is an app on your computer whose sync network
[you can host yourself](https://github.com/anyproto/any-sync-dockercompose); its
[MCP server](https://github.com/anyproto/anytype-mcp) is a separate program that talks to the app.

## What Inkling does not have

- An app for the desktop or the phone. It needs PostgreSQL, where salt.md does with one program and one file. More of this kind is in
  [Where Inkling is weaker](COMPARISON.md#where-inkling-is-weaker).
- A way to run more than one server process. Outline documents [running several](https://docs.getoutline.com/s/hosting/doc/horizontal-scaling-hkfU5Stao7).
- Sign-in with SAML, LDAP or SCIM; it has OpenID Connect. Docmost has [all three in its paid editions](https://github.com/docmost/docmost#paid-editions).
- An AI of its own. Text is written and summarized by the agents you connect.
- A company behind it, or a support contract. It is young and has few users.

What it was made for is several people whose agents write in the same notes: an agent changes one section
[against the version it read](MCP.md#guide-for-agents), its edits can wait [as suggestions](MCP.md#suggestions-edit-policy-and-claims) for a
person, and tasks can be [shared out on one board](SHARED-BOARD.md). If nobody else's agent writes in your notes, that
matters less, and one of the others may suit you better.

## Which one for what

- **One person, one computer:** probably none of these. A folder of Markdown files is simpler: [NOTES-MCP.md](NOTES-MCP.md).
- **A small team that wants the least to look after:** salt.md.
- **A company wiki for many people:** Outline, or Docmost with a paid license if agents should reach it.
- **Whiteboards and documents in one:** AFFiNE.
- **Documentation written from your Git repositories:** tela, whose [Atlas](https://github.com/zcag/tela#why-tela) does that.
- **Several people, each with their own agent, in the same pages and databases:** Inkling, Qotion or salt.md. Try the same task in each.

## Before you decide

Four questions the tables cannot answer for you. Each takes a few minutes on a trial installation.

1. Connect your agent, ask it to list its tools, and see whether it can write.
2. Sign in as a second person and check that their agent does not see your private pages.
3. Have two agents change the same paragraph at the same moment. Read what is left.
4. Make a backup and restore it somewhere else.

Something wrong or out of date here? [Open an issue](https://github.com/PROVE1352/inkling/issues) with a link to the source and it will be corrected.
