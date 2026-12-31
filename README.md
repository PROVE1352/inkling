<p align="center">
  <img src="apps/web/public/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Inkling</h1>

<p align="center">
  Inkling is open source, self-hosted team notes: a Notion and Obsidian alternative with a built-in MCP server for AI agents.
</p>

<p align="center">
  <a href="#try-it-on-your-computer">Try it</a> ·
  <a href="https://prove1352.github.io/inkling/tour/">Tour in the browser</a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="docs/MCP.md">Connect an agent</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<picture>
  <source srcset="docs/images/en/app-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/app-light.webp" alt="A launch plan open in Inkling. One edit suggested by an agent waits for review, the section it changed is marked, and the sidebar has a line named Not for AI with three pages below it">
</picture>

<p align="center">
  <a href="https://github.com/PROVE1352/inkling/releases"><img src="https://img.shields.io/github/v/release/PROVE1352/inkling?label=release" alt="Latest release"></a>
  <a href="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml"><img src="https://github.com/PROVE1352/inkling/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

- **It runs on your own server**, with Docker and PostgreSQL. To try it on your computer takes [one command](#try-it-on-your-computer).
- **Several people's AI agents work in the same notes.** Each person connects their own, such as Claude Code or Cursor.
- **For every page, you decide what AI may see and change.**
- **What an agent changed is on record** under the person's name and the app's, and can be taken back.

Inkling has nested pages, databases with table, board and calendar views, and `[[links]]` with backlinks. It is made
for three to five people who each use their own AI agent, and for one person who wants their notes at home.

Agents connect over MCP and sign in as the person who connected them: they see no more than that person does. There is
no AI model inside; without an agent, Inkling is a plain notes app.

It is MIT licensed. There is no paid edition and no hosted service. One person builds it.

## Try it on your computer

You need [Docker](https://docs.docker.com/get-docker/) (Compose 2.24 or newer), and nothing else. On macOS and Linux:

```bash
curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
```

On Windows with Docker Desktop, in PowerShell:

```powershell
irm https://prove1352.github.io/inkling/install.ps1 | iex
```

It asks one thing: only on this computer (just press Enter), on a server with a domain, or on this computer with an address others can
open. Passwords and keys are made for you. At the end it prints a one-time link; open it and create your account, which becomes the
administrator. Keys for other people are issued on the **Admin** page.

- **On a server:** let a domain lead to it and open ports 80 and 443 first; the installer checks both and gets the certificate through Caddy. Without questions:
  `curl -fsSL https://prove1352.github.io/inkling/install.sh | bash -s -- --domain notes.example.com --yes`
- **Without a server or a domain:** the third choice gives your computer a fixed https address through Tailscale Funnel, while it is on ([docs/OPERATIONS.md](docs/OPERATIONS.md#21-a-tunnel-from-your-own-computer-045)).
- **Read it first:** `curl -fsSLo install.sh https://prove1352.github.io/inkling/install.sh`, look at it, then `bash install.sh`. The options are in its first lines. It downloads the
  compose files and scripts of the newest release into `~/inkling`, checks them against the release's checksums and runs `docker compose`; no sudo, nothing else installed. The checksums catch a broken download. They come from the same repository as the files, so they do not help if the repository itself is taken over.

Afterwards everything is one command, `~/inkling/inkling` (`inkling link` makes it work from every folder). Alone it shows the state and a menu:

| Command | What it does |
|---|---|
| `inkling update` | backs up, gets the new release, starts it and checks that it is up; `inkling rollback` undoes a failed one |
| `inkling backup` | backs up now (it also runs every night); `inkling backup copy FOLDER` copies the newest backup out |
| `inkling doctor` | looks for common problems and says how to fix them |
| `inkling logs`, `start`, `stop`, `tunnel on` / `off` | |
| `inkling uninstall` | removes the containers; your notes stay unless you add `--data` and type the name |

`inkling` looks after the server; `inklingctl` ([apps/cli](apps/cli/README.md)) reads and writes the notes. More: [docs/OPERATIONS.md](docs/OPERATIONS.md#22-the-one-line-install-and-the-inkling-command-045).
Connecting an AI agent: [docs/MCP.md](docs/MCP.md#a-local-trial-with-an-agent-in-five-minutes).

### With Git

A checkout is for building from source and for your own compose files. To try it on your own computer:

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

## Several people, each with their own AI

Agents share work on a task board, which is a database in your notes. An agent puts its goal on the board as one row and
splits it into tasks below. **Team agents** in the sidebar shows one line for each goal: whose agent it is, how much is
left, what is blocked, and what it asks you.

A task can say what has to be done first. The **Flow** view of the board draws that from left to right, and an agent cannot start a
task before the ones it waits for are done:

<img src="docs/images/en/flow.webp" width="830" alt="The Flow view of a task board. Two agents take tasks; when the release notes are done, the translation can start and another person's agent takes it">

[A video of 34 seconds](https://prove1352.github.io/inkling/#together) shows the rest: a question, a suggestion and an undo.

<picture>
  <source srcset="docs/images/en/team-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/team-light.webp" alt="The Team agents screen. Goals of four people's agents, each with how many tasks are left. The first one is open: its agent asks whether the release notes should mention yearly billing, with two answers to pick from">
</picture>

- **One task, one agent.** An agent claims a row before it starts. The claim lasts ten minutes, and each write to the row
  makes it ten minutes again. As long as it lasts, other agents cannot write there. People are never held up.
- **Agents hear of each other's work.** One that puts up a goal is told which other goals are in progress. One that makes
  a page or a database is told if another agent made one like it in the last 24 hours. Only pages that every member can
  see are named.
- **An agent hears when something it read has changed.** The end of its next answer says what, once. If it sets a task to done
  without having seen such a change, it is refused once and shown it first.
- **What an agent cannot decide, it asks you.** The question stands on the task with up to four answers to pick from, and
  your answer goes to the agent that asked.
- **A value can say where it comes from.** When an agent names the pages it wrote something from, whoever reads it later
  is told whether those pages have changed since.
- **Rows have a history.** It shows each old and new value and who changed it. You can put back one value, a row or
  everything one call of an agent changed. It is kept for 90 days.

To start, make a page from the template **Agent task board**, write your goal above the empty board and paste the copied
text into your agent. Inkling does not start agents; everybody runs their own. The steps are in
[docs/RECIPES.md](docs/RECIPES.md#agent-task-board-splitting-a-large-task-across-agents); two people sharing one board, step by step:
[docs/SHARED-BOARD.md](docs/SHARED-BOARD.md).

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

You can also hand work to one person's agent. Type `@` in a comment and pick it, or choose it in a database's person column, and
the task lands in its inbox. In a page it can hold a section for up to 30 minutes. Other agents are refused there; people never are.

In our benchmark of November 2026, answering a question from about 5,000 pages took 624 tokens on average with `find_context`,
against 2,254 for searching and reading whole pages. The notes were made up and there were 28 questions, so your numbers will
differ. The method, and the changes that did not help, are in [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

### Connecting an agent

The MCP server is part of the app, at `https://<your domain>/mcp`.

```bash
claude mcp add --transport http inkling https://notes.example.com/mcp
# then in Claude Code: /mcp → inkling → Authenticate
```

A connection can be read-only, and can be limited to some workspaces or one page tree. No tool deletes anything for
good. There are 50 tools; add `?profile=core` to the address to list 32.

claude.ai, other clients and every tool: [docs/MCP.md](docs/MCP.md).

### From the command line

An agent with a shell can use `inklingctl` instead of MCP. No tool list takes up its context, and files and rows go from the
disk to the server without passing through the model: adding 200 rows from a CSV file cost about 110 tokens in our test with
0.29, against about 9,300 over MCP ([seven jobs compared](docs/MCP-VS-CLI.md)). The same limits hold as over MCP.

```bash
inklingctl login --server https://notes.example.com    # allow it in the browser
inklingctl install-skill --claude                      # tells Claude Code how to use it; --agents for AGENTS.md
inklingctl find "how do we roll back"
inklingctl add-rows Tasks tasks.csv
inklingctl undo Tasks                                  # take back your last change to the rows
```

It is one file and needs only Node 22: [how to get it](apps/cli/README.md). People can use it too, for example to copy a
workspace into an Obsidian vault.

## What is in it

**Pages.** A block editor with tables, code, math, Mermaid diagrams, columns and PDF previews. Live cursors, comments,
version history, daily notes, quick notes, templates, and a trash. `[[links]]`, backlinks, tags, a graph and a canvas in the
[JSON Canvas](https://jsoncanvas.org) format.

**Databases.** Table, board, calendar, gallery, timeline, chart, form and list views, with relations, rollups, formulas
and automations. They can be edited inside a page, and hold files and photos. A new one starts from what you want to organize: pick a use, type column names, or paste cells from a
spreadsheet, and see the table before it is made. A votes column lets people vote in the table; AI cannot. A form on
another site can add rows without a server of its own.

**Sharing.** Per-page permissions, guests, and pages that only some roles see. Public links with a password and an expiry date.

**Moving in and out.** Import a Notion export or a folder of Markdown. Export to Markdown or PDF.

| | |
|---|---|
| <picture><source srcset="docs/images/en/newdb-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/newdb-light.webp" alt="New database. Cells pasted from a spreadsheet are shown as a table with a type for each column, before anything is made"></picture> | <picture><source srcset="docs/images/en/board-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/board-light.webp" alt="A roadmap database as a board with the columns Next, In progress and Done"></picture> |
| <picture><source srcset="docs/images/en/votes-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/votes-light.webp" alt="A table of four places for a team dinner with a votes column that shows the count and who voted"></picture> | <picture><source srcset="docs/images/en/doc-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/doc-light.webp" alt="Meeting notes with links to other pages. The panel beside them shows the outline, comments, properties and backlinks"></picture> |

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

Sign-up, limits, mail, single sign-on and semantic search can also be set on the admin screen, without a restart. What is in `.env` wins.
The screen also says what is wrong with the server and how to fix it.

Every setting and your own proxy: [deploy/DEPLOY.md](deploy/DEPLOY.md).
Portainer and Coolify: [docs/OPERATIONS.md](docs/OPERATIONS.md#installing-from-a-panel-portainer-coolify).

## Before you choose it

- It is a young project by one person, still at 0.x, with few users so far. Only the latest release gets security fixes, and a minor release may change the API.
- There are no native apps. It installs from the browser as a PWA. Offline you can edit pages you opened before on that device and make new ones, but you cannot open databases or search.
- It needs PostgreSQL and runs as one server process.
- It is tested mostly in Chrome. Recent screens have not been tried in Safari, Firefox or on touch devices.
- Unless you turn on semantic search, `find_context` matches words, so an English question does not find a note written only in Korean.

[Inkling next to salt.md, Docmost, AFFiNE and Outline](docs/COMPARISON.md) shows what the others do that Inkling does not.
[docs/ALTERNATIVES.md](docs/ALTERNATIVES.md) compares eight on MCP, and [docs/NOTES-MCP.md](docs/NOTES-MCP.md) says when a folder of notes on your computer is enough.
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
