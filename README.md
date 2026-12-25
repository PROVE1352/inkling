<p align="center">
  <img src="apps/web/public/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Inkling</h1>

<p align="center">
  Notes that a small team and its AI agents write together, on your own server.<br>
  For every page, you decide what AI may see and change.
</p>

<p align="center">
  <a href="#try-it-on-your-computer">Try it</a> ·
  <a href="https://prove1352.github.io/inkling/tour/">Tour in the browser</a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="docs/MCP.md">Connect an agent</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/PROVE1352/inkling/releases"><img src="https://img.shields.io/github/v/release/PROVE1352/inkling?label=release" alt="Latest release"></a>
  <a href="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml"><img src="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

<picture>
  <source srcset="docs/images/en/app-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/app-light.webp" alt="A launch plan open in Inkling. One edit suggested by an agent waits for review, the section it changed is marked, and the sidebar has a line named Not for AI with three pages below it">
</picture>

Inkling has nested pages, databases with table, board and calendar views, and `[[links]]` with backlinks. It is made
for three to five people who each use their own AI agent, and for one person who wants their notes at home.

Agents such as Claude Code connect over MCP and work in the same pages. Each one signs in as the person who connected
it: it sees no more than that person does, and its changes carry both names. There is no AI model inside; without an
agent, Inkling is a plain notes app.

It is MIT licensed. There is no paid edition and no hosted service. One person builds it.

## Try it on your computer

You need Docker with the Compose plugin.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
./deploy/local.sh
```

The script pulls the image, starts Inkling on a free port (usually http://localhost:3000) and prints a one-time link.
Open the link and create your account, which becomes the administrator. The trial is reachable from this computer
only and makes no backups. `./deploy/local.sh stop` stops it, and `./deploy/local.sh destroy` deletes its containers and data.

To connect Claude Code to the trial, make an agent connection token in **Settings › Connections** and run:

```bash
claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <token>"
```

Then ask it to find something in your notes, or to add a line to a page.

If you only want to see how an agent edits a note, the [tour](https://prove1352.github.io/inkling/tour/) runs in the
browser. It is a simulation with made-up notes, not a server you can write in.

## You decide what AI may do

Open a page's **⋯** menu, choose **AI access** and pick one of five. It holds for every AI connection, on that page and
everything under it. People are not affected, and a page you have not set can be edited by AI as before.

| AI access | What AI may do |
|---|---|
| **Hidden** | Its title and text do not reach AI: not in search, not in lists, not in exports |
| **Read only** | AI reads it and changes nothing |
| **Add at the end** | New pages, and text at the end. What is there stays |
| **Suggest** | Every edit waits until a person accepts it |
| **Edit** | Whatever the person who connected the agent may do |

<p>
  <picture>
    <source srcset="docs/images/en/side-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/en/side-light.webp" width="36%" align="top" alt="The page list. Small signs mark the pages with a limit, and a line named Not for AI hides the three pages below it">
  </picture>
  <picture>
    <source srcset="docs/images/en/access-dark.webp" media="(prefers-color-scheme: dark)">
    <img src="docs/images/en/access-light.webp" width="46%" align="top" alt="The AI access dialog of a page with Hidden, Read only, Add at the end, Suggest and Edit. Suggest is chosen">
  </picture>
</p>

To set several pages at once, press the **+** between two pages in the sidebar. That draws a line, and the line can
have an AI access of its own for the pages below it. When you move a page to a place where AI may do more, it keeps its
limit and Inkling asks you. An agent can ask for more access, and a person answers.

Some things a limit cannot do. It cannot take back what an AI has already read, and it does not cover a title typed into
another page, a public link, a template made before you hid the page, or a file that is on no page. An AI may also guess
from a refusal that something hidden is there. The [user guide](docs/GUIDE.md) has the details.

## What happens when an agent edits

| The problem | What Inkling does |
|---|---|
| It reads whole pages to answer one question | `find_context` returns only the sections that match, within a token budget. A long page answers with its outline first |
| It overwrites what someone wrote in the meantime | It changes one section, against the version it read. If the section changed since, nothing is written and it gets the current text |
| You can't tell what it changed | Direct edits are labelled "Priya Nair (via Claude Code)" and kept as versions. You can revert one change, or everything an agent did on a page |
| It follows instructions hidden in a note | Note text is marked as untrusted. After reading text that looks like prompt injection, a connection can only suggest for an hour |

Suggested edits are split into changes, and you can take some and leave the rest:

<picture>
  <source srcset="docs/images/en/review-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/review-light.webp" width="720" alt="Suggested edits for the Risks section, by Jordan Lee via Claude Code. Change 1 is ticked, change 2 is not, and the button reads Apply selected (1)">
</picture>

You can also hand work to an agent. Type `@` in a comment and pick it, or choose it in a database's person column, and
the task lands in its inbox. While it works it can hold a section for up to 30 minutes. Other agents are refused there; people never are.

In our benchmark, answering a question from about 5,000 pages took 624 tokens on average with `find_context`, against
2,254 for searching and reading whole pages. The notes were made up and there were 28 questions, so your numbers will
differ. The method, and the changes that did not help, are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

### Connecting an agent

The MCP server is part of the app, at `https://<your domain>/mcp`.

```bash
claude mcp add --transport http inkling https://notes.example.com/mcp
# then in Claude Code: /mcp → inkling → Authenticate
```

A connection can be read-only, and can be limited to some workspaces or one page tree. No tool deletes anything for
good. There are 50 tools; add `?profile=core` to the address to list 32. An agent with a shell can use the
[`inklingctl`](apps/cli/README.md) command instead, which sends files and rows to the server without passing them through
the model: adding 200 rows from a CSV file cost about 110 tokens in our test, against about 9,300 over MCP.

claude.ai, other clients and every tool: [docs/MCP.md](docs/MCP.md).

## What is in it

**Pages.** A block editor with tables, code, math, Mermaid diagrams, columns and PDF previews. Live cursors, comments,
version history, daily notes, templates, and a trash. `[[links]]`, backlinks, tags, a graph and a canvas in the
[JSON Canvas](https://jsoncanvas.org) format.

**Databases.** Table, board, calendar, gallery, timeline, chart, form and list views, with relations, rollups, formulas
and automations. A new one starts from what you want to organize: pick a use, type column names, or paste cells from a
spreadsheet, and see the table before it is made. A votes column lets people vote in the table; AI cannot.

**Sharing.** Roles, per-page permissions and guests. Public links with a password and an expiry date.

**Moving in and out.** Import a Notion export or a folder of Markdown. Export to Markdown or PDF.

| | |
|---|---|
| <picture><source srcset="docs/images/en/newdb-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/newdb-light.webp" alt="New database. Cells pasted from a spreadsheet are shown as a table with a type for each column, before anything is made"></picture> | <picture><source srcset="docs/images/en/board-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/board-light.webp" alt="A roadmap database as a board with the columns Next, In progress and Done"></picture> |
| <picture><source srcset="docs/images/en/votes-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/votes-light.webp" alt="A table of four places for a team dinner with a votes column that shows the count and who voted"></picture> | <picture><source srcset="docs/images/en/doc-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/doc-light.webp" alt="Meeting notes with links to other pages. The panel beside them lists backlinks, outgoing links, tags and history"></picture> |

The interface is in English and Korean. Where everything is: [docs/GUIDE.md](docs/GUIDE.md).

## Run it on a server

Point a domain at the server and open ports 80 and 443. Caddy gets the certificate.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
cp .env.example .env     # set PUBLIC_URL, DOMAIN, POSTGRES_PASSWORD, BACKUP_PASSPHRASE, APP_SECRET_KEY
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
./deploy/signup-key.sh new "first admin"     # prints the link and the key for the first account
```

It runs the app, PostgreSQL, Caddy and a backup container, from images for amd64 and arm64. With 13 accounts and 485
pages, the app used about 127 MiB of memory at rest and PostgreSQL about 182 MiB (November 2026, 4-core arm64 server).

Backups run every day, and the newest one is test-restored once a week. They stay on the same machine until you
[set up a copy elsewhere](docs/BACKUP.md).

To upgrade, read the release notes, take a backup, and restart with the new image. The database is updated at start.

```bash
./deploy/backup.sh
git pull
docker compose -f compose.yaml -f deploy/compose.caddy.yaml pull app
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
```

The way back to an older version is to restore the backup. Coming from 0.18 or older needs one
more setting: [docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades).

Every setting, mail, single sign-on, semantic search and your own proxy: [deploy/DEPLOY.md](deploy/DEPLOY.md).
Portainer and Coolify: [docs/OPERATIONS.md](docs/OPERATIONS.md#installing-from-a-panel-portainer-coolify).

## Before you choose it

- It is a young project by one person, still at 0.x, with few users so far. Only the latest release gets security fixes, and a minor release may change the API.
- There are no native apps. It installs from the browser as a PWA, and offline you can only open and edit pages you opened before on that device.
- It needs PostgreSQL and runs as one server process.
- It is tested mostly in Chrome. Recent screens have not been tried in Safari, Firefox or on touch devices.
- Unless you turn on semantic search, `find_context` matches words, so an English question does not find a note written only in Korean.

[Inkling next to salt.md, Docmost, AFFiNE and Outline](docs/COMPARISON.md) shows what the others do that Inkling does not.
In short: if you want desktop and phone apps that work fully offline, look at [Joplin](https://github.com/laurent22/joplin) or
[Trilium](https://github.com/TriliumNext/Trilium). If a whiteboard is the centre of your work, look at
[AFFiNE](https://github.com/toeverything/AFFiNE). If you want a single binary with SQLite and MCP, look at
[salt.md](https://github.com/saltmd/salt.md).

Open problems are listed by severity in [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md).

## Security

Inkling assumes that the members of a workspace trust each other: by default they can all read and edit its shared
pages. Private pages are visible only to their author, and guests see only what was shared with them. Marking note
text as untrusted lowers the risk of prompt injection but does not remove it. The real limits are what you let a
connection see and edit.

Before you open a server to the internet, go through [the checklist](docs/OPERATIONS.md#before-first-deploy). Please
report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first.
[CONTRIBUTING.md](CONTRIBUTING.md) has the development setup and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how
the parts fit together.

Inkling was designed and written with heavy use of AI coding agents, then reviewed several times for concurrency,
resource use and security. The reasons behind decisions are in [docs/adr/](docs/adr/README.md). Please check it as you
would any new project before you trust it with important data.

## License

[MIT](LICENSE). Third-party components are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
