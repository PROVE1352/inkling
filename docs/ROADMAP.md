# Roadmap

> What Inkling has, what is in development and what it does not do. As of 0.47.2 (1 January 2027). This is a one-developer
> project, so there are no dates. 한국어: [ROADMAP.ko.md](ROADMAP.ko.md).

Inkling is an open source notes app for teams that you run on your own computer or your team's server. People and AI agents work
together on the same pages. The current focus is on how the agents of several people work together, and on screens that are easy to read.

## Being worked on

- **An activity timeline for each agent**, and a review screen for a goal once it is done. Both show only what the server has recorded.
- **A home screen for each workspace**: the dates of this week, what needs your answer, and what AIs are working on.
- **Testing mail, SSO and Notion against the real services.** So far these admin settings have been tested only against local stand-in servers.
- **Testing the install on macOS and Windows.** The one-line installer is tested on Ubuntu for every release. The other two do not have automated tests yet.

## Later

- Faster saving of very long pages. A page with thousands of blocks takes about 7 seconds to save ([known issues](KNOWN-ISSUES.md#added-in-0472)).
- Handwriting with a pen on PDFs, without lag on slower computers.
- Better support for Safari, Firefox and touch devices. Recent screens have been tested mostly in Chrome.
- Less server load when a database that many people have open changes ([known issues](KNOWN-ISSUES.md)).
- Under consideration: moving part of the collaboration server to Rust with `yrs`. Saving a page is the heaviest step of an edit, and
  this part can move without touching the browser code. Each step will be decided by measuring it
  ([ADR 0759](adr/0759-hardware-cache-hot-loops-measured-and-rust-notes.md)).

## What it leaves to others

- **Inkling does not start or schedule agents, and has no built-in AI model.** Everyone runs and connects their own agent.
- **There are no native apps.** You install it from the browser as a PWA.
- **It supports only PostgreSQL and a single server process.** There is no SQLite or multi-node cluster support.
- **There is no paid edition.** Every feature is in this repository under the MIT license.

## Where it came from

| When | Versions | Main changes |
|---|---|---|
| July to September 2026 | Before the first release | Pages, live editing, Markdown and Obsidian export, databases, canvas, search, comments, public links |
| November 2026 | Up to 0.27 | First public release, MCP server, suggested edits, backups tested by restoring them, offline pages, templates |
| December 2026 | 0.28 to 0.36 | AI access per page, votes, new design, databases edited inside a page, row claims, row history, roles |
| December 2026 | 0.37 to 0.43 | Team agents, forms on other websites, sources for values, task dependencies and the Flow view |
| December 2026 | 0.45 to 0.47 | One-line install, agents told about changes, server settings on the admin screen |

The [changelog](../CHANGELOG.md) lists every change, and the main design decisions are in [docs/adr](adr/README.md). If there is a feature you
want, open an [issue](https://github.com/PROVE1352/inkling/issues).
