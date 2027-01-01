<p align="center">
  <img src="apps/web/public/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">Inkling</h1>

<p align="center">
  Inkling is an open source, self-hosted notes app for teams. It is an alternative to Notion and Obsidian with a built-in MCP server, so AI agents can work in the same notes as you.
</p>

<p align="center">
  <a href="https://demo.inkling.kro.kr/">Demo</a> ·
  <a href="#try-it-on-your-computer">Install</a> ·
  <a href="docs/GUIDE.md">User guide</a> ·
  <a href="docs/MCP.md">Connect your AI</a> ·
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

- Runs on your computer or your team's server with Docker and PostgreSQL. Trying it locally takes [one command](#try-it-on-your-computer).
- Everyone's AI agents work in the same notes. Connect whichever you use: Claude Code, Codex, Cursor and others.
- You decide, page by page, what AI can see and edit.
- Every change an agent makes is recorded with the person's name and the app's, and you can undo it.

<p align="center">
  <a href="https://prove1352.github.io/inkling/#video"><img src="docs/images/en/promo.webp" width="830" alt="Introduction video, 31 seconds. Agents of three people take tasks from one board, one asks a person a question, and a suggested edit is applied in part and then undone"></a>
</p>

Organize pages in a tree, build databases with table, board and calendar views, and connect documents with `[[links]]`. Inkling
is designed for teams of three to five people who each bring their own AI agent. It also works well for one person who wants to
keep their notes on their own server.

Agents connect over MCP and have the same permissions as the person who connected them. Inkling has no AI model of its own, so
without an agent it is a regular notes app.

Inkling is MIT licensed and maintained by one developer. There is no paid edition and no hosted service.

## Try it on your computer

You can look around the [demo](https://demo.inkling.kro.kr/) before you install anything. It needs no sign-up, and a trial account is deleted after 30 days.

All you need is [Docker](https://docs.docker.com/get-docker/) (Compose 2.24 or newer). On macOS and Linux, run:

```bash
curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
```

On Windows, start Docker Desktop and paste this into PowerShell:

```powershell
irm https://prove1352.github.io/inkling/install.ps1 | iex
```

The installer asks where you will use Inkling: only on this computer (press Enter), on a server with a domain (it asks for the domain), or on this
computer but reachable from outside. Passwords and keys are generated for you. When it finishes, it prints a one-time link.
The account you create there is the administrator, and can issue signup keys for other people on the **Admin** page.

- **On a server:** first point your domain at the server and open ports 80 and 443. The installer checks both, and Caddy gets the TLS certificate. To install without questions, run
  `curl -fsSL https://prove1352.github.io/inkling/install.sh | bash -s -- --domain notes.example.com --yes`.
- **Without a server or a domain:** choose the third option. Tailscale Funnel gives your computer a fixed HTTPS address that works while the computer is on ([docs/OPERATIONS.md](docs/OPERATIONS.md#21-a-tunnel-from-your-own-computer-045)).
- **To read the script first:** download it with `curl -fsSLo install.sh https://prove1352.github.io/inkling/install.sh`, look through it, then run `bash install.sh`. The options are listed at the top. The script downloads the
  compose files and management scripts of the latest release into `~/inkling`, verifies their checksums and runs `docker compose`. It does not use `sudo` or install other packages. The checksums catch files damaged in transit. They come from the same repository as the files, so they do not protect you if the repository itself is compromised.

After that, you manage everything with one command, `~/inkling/inkling`. Run `inkling link` once to use it from any folder. Without arguments it shows the current status and a menu.

| Command | What it does |
|---|---|
| `inkling update` | Backs up, downloads and starts the new version, and checks that it is running. If that fails, `inkling rollback` takes you back |
| `inkling backup` | Backs up now. Backups also run every night, and `inkling backup copy FOLDER` copies the latest one elsewhere |
| `inkling doctor` | Finds common setup problems and tells you how to fix them |
| `inkling logs`, `start`, `stop`, `tunnel on` / `off` | Shows the logs, starts or stops Inkling, turns the tunnel on or off |
| `inkling uninstall` | Removes only the containers. Your notes are deleted only if you add `--data` and type the name it asks for |

`inkling` manages the server. `inklingctl` ([apps/cli](apps/cli/README.md)) is the command line tool that reads and writes notes. For details, see [docs/OPERATIONS.md](docs/OPERATIONS.md#22-the-one-line-install-and-the-inkling-command-045).
To connect an AI agent, follow [docs/MCP.md](docs/MCP.md#a-local-trial-with-an-agent-in-five-minutes).

### With Git

Clone the repository if you want to build from source or edit the compose files. To run it locally:

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
./deploy/local.sh
```

This pulls the image, starts Inkling on a free port (<http://localhost:3000> by default) and prints a one-time signup link. The
first account you create there is the administrator. A server started this way can be reached only from this computer and has no automatic
backups. Stop it with `./deploy/local.sh stop`, or delete its containers and data with `./deploy/local.sh destroy`.

To connect Claude Code, create an agent connection token in **Settings › Connections** and run:

```bash
claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <token>"
```

Once connected, ask it to search your notes or edit a page.

## Several people, each with their own AI

Agents divide work on a task board, which is a database in your notes. An agent adds its goal as one row and lists the tasks
below it. **Team agents** in the sidebar then shows one line per goal: whose agent is on it, how many tasks are left, what is blocked and
what needs your answer.

Tasks can depend on each other. The board's **Flow** view draws the order from left to right, and an agent cannot start
a task until the ones before it are done.

<img src="docs/images/en/flow.webp" width="830" alt="The Flow view of a task board. Two agents take tasks; when the release notes are done, the translation can start and another person's agent takes it">

<picture>
  <source srcset="docs/images/en/team-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/team-light.webp" alt="The Team agents screen. Goals of four people's agents, each with how many tasks are left. The first one is open: its agent asks whether the release notes should mention yearly billing, with two answers to pick from">
</picture>

- **Each task belongs to one agent.** An agent claims a row for ten minutes before it starts, and each write to the row resets the ten minutes.
  Until the claim ends, other agents cannot change that row. People always can.
- **Agents know what the others are doing.** An agent that adds a goal gets a list of the other goals in progress. When it creates a page or a
  database, it is told if another agent made something similar in the last 24 hours. Only pages that every member can see are mentioned.
- **Agents hear about changes to what they read.** If someone edits a section or a row an agent has read, its next response ends with a
  one-time note of what changed. If the agent tries to mark a task done without having seen the change, Inkling stops it once and shows the
  current content first.
- **Agents ask you when they can't decide.** The question stays on the task, with up to four answers to choose from. Your answer goes back
  to the agent that asked.
- **Sources stay attached.** When an agent records the pages it used, people and agents who read the result later can see whether those
  pages have changed since.
- **Every row has a history.** It shows the old value, the new value and who made the change. You can undo one value, a whole row, or
  everything an agent changed in one call. History is kept for 90 days.

To start, create an **Agent task board** from the templates, type your goal above the empty board, and paste the copied text into your
agent. Inkling does not run agents for you; everyone runs and connects their own. The steps are in
[docs/RECIPES.md](docs/RECIPES.md#agent-task-board-splitting-a-large-task-across-agents), and
[docs/SHARED-BOARD.md](docs/SHARED-BOARD.md) walks through two people sharing one board.

## Set what AI can do on each page

Open a page's **⋯** menu, choose **AI access** and pick one of five levels. It applies to every connected AI, on that page and all
pages under it. It does not affect people. By default, AI can edit a page you have not set.

| AI access | What AI can do |
|---|---|
| **Hidden** | Nothing. AI never receives the title or the content, and the page is left out of search, lists and exports |
| **Read only** | Read the page, without changing anything |
| **Add at the end** | Create new pages and add text at the end. Existing content stays as it is |
| **Suggest** | Propose edits that wait until a person accepts them |
| **Edit** | Make any edit that the person who connected the agent could make |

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

To set several pages at once, click the **+** between two pages in the sidebar. This adds a divider, and you can set AI access for
all the pages below it. If you move a page to a place where AI can do more, Inkling asks whether to keep the page's limit. An agent can
request more access, but a person decides.

There are limits to this. Inkling cannot take back what an AI has already read. Titles written on other pages, public links, templates made before you hid a page and files
that belong to no page are not hidden. When AI is refused, it may also be able to guess that a hidden page exists. See
the [user guide](docs/GUIDE.md) for details.

## What happens when an agent edits

Inkling is designed around the problems teams run into when they give agents shared notes.

| Common problem | What Inkling does |
|---|---|
| It reads whole pages to answer one question | `find_context` returns only the sections that match the question, within a token budget. Long pages return an outline first |
| It overwrites what someone just wrote | An agent edits one section, based on the version it read. If the section has changed, the write is refused and the agent gets the current text |
| You can't tell what it changed | Direct edits are labelled "Priya Nair (via Claude Code)" and saved as versions. You can undo one edit, or everything an agent changed on a page |
| It follows instructions hidden in a note | Note content is passed on as untrusted. A connection that reads text suspected of prompt injection can only make suggestions for the next hour |

Suggestions are split into separate changes, so you can apply only the ones you want.

<picture>
  <source srcset="docs/images/en/review-dark.webp" media="(prefers-color-scheme: dark)">
  <img src="docs/images/en/review-light.webp" width="720" alt="Suggested edits for the Risks section, by Jordan Lee via Claude Code. Change 1 is ticked, change 2 is not, and the button reads Apply selected (1)">
</picture>

You can also hand work to a specific person's agent. Mention it with `@` in a comment, or choose it in a database's person property, and the task
goes to that agent's inbox. While editing, an agent can claim a section for up to 30 minutes. This blocks other agents, never people.

In November 2026 we measured question answering on sample notes of about 5,000 pages. `find_context` used 624 tokens on average, compared with
2,254 for searching and then reading whole pages. This was a test set with 28 questions, so your results may differ.
[docs/PERFORMANCE.md](docs/PERFORMANCE.md) describes the method and the attempts we dropped because they did not help.

### Connect an agent

The MCP server is built into the app. Its endpoint is `https://<your domain>/mcp`.

```bash
claude mcp add --transport http inkling https://notes.example.com/mcp
# then in Claude Code: /mcp → inkling → Authenticate
```

You can make a connection read-only, or limit it to certain workspaces or a page tree. There is deliberately no tool for permanent
deletion.

There are 50 tools in total. Add `?profile=core` to the address to list only the 32 core ones.

[docs/MCP.md](docs/MCP.md) explains every tool and how to connect Claude, Codex, Cursor and other clients.

### Use the command line

An agent that can use a shell can work with the `inklingctl` CLI instead of MCP. There is no tool list taking up context, and files and tables go
straight to the server without passing through the model. In version 0.29, adding 200 rows from a CSV file took about 110 tokens, compared with about
9,300 over MCP ([seven jobs compared](docs/MCP-VS-CLI.md)). Permissions and limits are the same as over MCP.

```bash
inklingctl login --server https://notes.example.com    # allow it in the browser
inklingctl install-skill --claude                      # install the skill for Claude Code; --agents for AGENTS.md
inklingctl find "how do we roll back"
inklingctl add-rows Tasks tasks.csv
inklingctl undo Tasks                                  # undo your last change to the rows
```

It is a single file that needs only Node 22. See [apps/cli/README.md](apps/cli/README.md) to install it. It is handy for people too, for
example to copy a workspace into an Obsidian vault.

## Features

The block editor supports tables, code, math, Mermaid diagrams, columns and PDF previews. When several people open the same page, you
see each other's cursors live. There are also comments, version history, a trash, daily notes, quick notes and templates. Explore pages connected
with `[[links]]` through backlinks and a graph. Canvases are saved in the [JSON Canvas](https://jsoncanvas.org) format that Obsidian uses.

Databases have table, board, calendar, gallery, timeline, chart, form and list views, with relations, rollups, formulas and automations.
You can edit a database right inside a page and attach files and images to its cells. To make a new one, pick a use, type column names or paste cells from a
spreadsheet, and you see a preview of the table first. Add a votes property to run a poll in the table; AI cannot vote. You can also
collect rows from a form on another website.

| | |
|---|---|
| <picture><source srcset="docs/images/en/newdb-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/newdb-light.webp" alt="New database. Cells pasted from a spreadsheet are shown as a table with a type for each column, before anything is made"></picture> | <picture><source srcset="docs/images/en/board-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/board-light.webp" alt="A roadmap database as a board with the columns Next, In progress and Done"></picture> |
| <picture><source srcset="docs/images/en/votes-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/votes-light.webp" alt="A table of four places for a team dinner with a votes column that shows the count and who voted"></picture> | <picture><source srcset="docs/images/en/doc-dark.webp" media="(prefers-color-scheme: dark)"><img src="docs/images/en/doc-light.webp" alt="Meeting notes with links to other pages. The panel beside them shows the outline, comments, properties and backlinks"></picture> |

You can set permissions per page, show a page only to certain roles, and invite guests from outside. Public links can have a password and an expiry date.
Import a Notion export zip or a folder of Markdown files, and export to Markdown or PDF.

The interface is available in English and Korean. The [user guide](docs/GUIDE.md) shows where everything is and how to use it. If
you were invited to someone else's server, start there.

## Run it on a server

Point your domain at the server, open ports 80 and 443, run the [install command](#try-it-on-your-computer) on the server and choose the second
option. The `inkling` command then takes care of updates and backups.

To manage the compose files yourself, install it like this instead. Either way, Caddy gets the TLS certificate automatically.

```bash
git clone https://github.com/PROVE1352/inkling.git && cd inkling
cp .env.example .env     # set PUBLIC_URL, DOMAIN, POSTGRES_PASSWORD, BACKUP_PASSPHRASE, APP_SECRET_KEY
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
./deploy/signup-key.sh new "first admin"     # prints the link and the key for the first account
```

This starts the app, PostgreSQL, Caddy and a backup container. Images are available for amd64 and arm64. On a server with 15 accounts and about
2,700 pages (arm64, 4 cores), the app used about 203 MiB of memory and PostgreSQL about 305 MiB (January 2027).

Backups run daily, and once a week the latest one is restored as a test. They are stored on the same server, so make sure to
[set up a copy elsewhere](docs/BACKUP.md).

If you installed with Git, upgrade by reading the release notes, making a backup and restarting with the new image. Database migrations run when the app starts.

```bash
./deploy/backup.sh
git pull
docker compose -f compose.yaml -f deploy/compose.caddy.yaml pull app
docker compose -f compose.yaml -f deploy/compose.caddy.yaml up -d
```

You can change sign-up rules, limits, mail, SSO and semantic search on the admin screen. Changes apply as soon as you save them, without a
restart. Values set in `.env` take priority. If something is wrong with the server, the same screen shows the cause and how to fix it.

To go back to an older version, restore the backup you made before the upgrade; anything written since then is lost. `inkling rollback`, for an update that failed, does the same. Upgrading from 0.18 or older needs one more setting, so read
[docs/OPERATIONS.md](docs/OPERATIONS.md#upgrades) first.

[deploy/DEPLOY.md](deploy/DEPLOY.md) covers mail, single sign-on, semantic search and running behind your own reverse proxy. For Portainer and
Coolify, see [docs/OPERATIONS.md](docs/OPERATIONS.md#installing-from-a-panel-portainer-coolify).

## Before you choose Inkling

Inkling is a 0.x project by one developer and does not have many users yet. Only the latest release gets security fixes, and a minor release
may change the API.

There are no native desktop or mobile apps; you install it from the browser as a PWA. Offline, you can edit pages you have opened on that device
and create new ones, but you cannot open databases or search. PostgreSQL is required, and Inkling runs on a single server only.

Unless you turn on semantic search, `find_context` matches keywords only. A question in English will not find a note written only in Korean.

Most testing is done in Chrome. Recently added screens have not been tested enough in Safari, in Firefox or on touch devices.

[docs/COMPARISON.md](docs/COMPARISON.md) compares Inkling with salt.md, Docmost, AFFiNE and Outline, including what they have and Inkling does
not. [docs/ALTERNATIVES.md](docs/ALTERNATIVES.md) compares eight tools on MCP, and [docs/NOTES-MCP.md](docs/NOTES-MCP.md) helps you decide
whether a local folder of notes is enough if you work alone. If you need desktop and mobile apps that work fully offline,
[Joplin](https://github.com/laurent22/joplin) or [Trilium](https://github.com/TriliumNext/Trilium) is a good fit. If whiteboards are at the
centre of your work, look at [AFFiNE](https://github.com/toeverything/AFFiNE). If you want MCP in a light setup with a single binary and SQLite, look at
[salt.md](https://github.com/saltmd/salt.md).

Open issues are listed by severity in [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md).

## Security

Inkling assumes that members of a workspace trust each other. Unless you change the settings, every member can read and edit shared pages.
Only the author can see a private page, and guests see only the pages shared with them.

Marking note content as untrusted does not fully prevent prompt injection. What protects you in practice is the read and write access you
give each connection.

Before you open a server to the internet, go through the [deployment checklist](docs/OPERATIONS.md#before-first-deploy). Please do not report
vulnerabilities in public issues; follow [SECURITY.md](SECURITY.md) instead.

## Contributing

Bug reports and pull requests are welcome. For larger changes, please open an issue first. [CONTRIBUTING.md](CONTRIBUTING.md) covers the
development setup and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) the overall structure.

AI coding agents were used heavily in the design and implementation. Concurrency, resource management and security were reviewed
separately, several times, and the main design decisions are recorded in [docs/adr/](docs/adr/README.md). Please look at the code yourself
before you trust it with important data.

## License

Inkling is [MIT](LICENSE) licensed. Third-party components are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
