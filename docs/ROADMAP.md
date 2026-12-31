# Roadmap

> What is there, what is being worked on and what Inkling leaves to others. As of 0.47.1 (1 January 2027). There are no dates:
> it is made by one person. 한국어: [ROADMAP.ko.md](ROADMAP.ko.md).

Inkling is notes and databases on your own server, where people and their AI agents work on the same pages. New work goes first
to how agents of several people work together, and to screens that are easy to read.

## Being worked on

- **A timeline of what each agent did**, and a look back at a goal once it is done. It shows only what the server has recorded.
- **Mail, company sign-in and Notion with real providers.** The admin screen for them was tried against local stand-ins only.
- **Installing on macOS and Windows.** The one-line install is tested on Ubuntu for every release, on the other two not yet.

## Later

- Writing with a pen on PDF pages, without delay on slower computers.
- Safari, Firefox and touch devices: recent screens have been tried mostly in Chrome.
- Reading a changed database costs less for the server when many people have it open ([known issues](KNOWN-ISSUES.md)).
- Perhaps: parts of the collaboration server in Rust, on `yrs`. Storing a page is the heaviest work per edit, and this part could
  move without touching the browser. Each step would be decided on measurements
  ([ADR 0759](adr/0759-hardware-cache-hot-loops-measured-and-rust-notes.md)).

## What it leaves to others

- **It does not start or schedule agents, and has no model inside.** Everybody runs their own agent and connects it.
- **No native apps.** It installs from the browser as a PWA.
- **One server process with PostgreSQL.** No SQLite, no cluster.
- **No paid edition.** Everything is in this repository, under the MIT licence.

## Where it came from

| When | Versions | What came |
|---|---|---|
| July to September 2026 | before the first release | Pages, live editing, Markdown and Obsidian export, databases, canvas, search, comments, public links |
| November 2026 | up to 0.27 | First public release, MCP server, suggestions, backups that are tested, offline pages, templates |
| December 2026 | 0.28 to 0.36 | AI access for each page, votes, one look everywhere, editing a database inside a page, claims on rows, row history, roles |
| December 2026 | 0.37 to 0.43 | Team agents, connecting another site, where a value comes from, the order of tasks and the Flow view |
| December 2026 | 0.45 to 0.47 | Install with one line, agents hear what changed, server settings on the admin screen |

Every change is in the [changelog](../CHANGELOG.md), every decision in [docs/adr](adr/README.md). To ask for something, open an
[issue](https://github.com/PROVE1352/inkling/issues).
