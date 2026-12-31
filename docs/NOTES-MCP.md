# Connect your notes to Claude over MCP: local vault, Notion or your own server

한국어: [NOTES-MCP.ko.md](NOTES-MCP.ko.md).

Claude and other AI agents can read and write notes through MCP, a common way for an AI app to use a program. There are three ways
to set that up, and which one fits depends on where your notes are and how many people use them.

## Short answer

- **You alone, on one computer:** keep the notes as files on it, for example an Obsidian vault, and connect the agent locally.
  There is no server to look after and it works offline. A server, Inkling included, would only be more work.
- **Your notes are in Notion already:** use Notion's own MCP server. There is nothing to install.
- **Several people, each with their own AI, and the notes should stay on your own machine:** run a server with MCP built in.

In all three, what the AI reads goes to the company whose model you use. "Local" says where the notes are kept, not that
the AI sees nothing. Obsidian says the same [about its own connectors](https://obsidian.md/help/connectors).

## The three side by side

Checked on 31 December 2026. Every cell links to its source or says "Not confirmed".

| | Obsidian vault, local MCP | Notion's MCP | Your own server (Inkling) |
|---|---|---|---|
| Where the notes are | [Markdown files in a folder on your computer](https://obsidian.md/help/data-storage) | [In your Notion workspace](https://developers.notion.com/guides/mcp/overview), at Notion | [In a database on the computer or server you installed it on](../deploy/DEPLOY.md) |
| What you install | [The app and a community plugin](https://github.com/coddingtonbear/obsidian-local-rest-api#quick-start) | [Nothing](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Docker, and the server in it](https://github.com/PROVE1352/inkling#try-it-on-your-computer) |
| How the agent signs in | [An API key from the plugin](https://github.com/coddingtonbear/obsidian-local-rest-api#mcp-clients) | [OAuth in the browser](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [OAuth](MCP.md#claude-code), or [a token](MCP.md#apps-that-cannot-sign-in-agent-connection-tokens) on a plain `http://` address |
| Works from claude.ai and the phone | [No: those connect from Anthropic's servers and cannot reach your computer](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | [Yes](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Only if the server is on the internet with HTTPS](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| Several people | [Shared vault through Obsidian Sync, up to 20 people, all with the same rights](https://obsidian.md/help/sync/collaborate) | [Yes, with Notion's permissions](https://www.notion.com/help/notion-mcp) | [Yes, with roles and rights per page](GUIDE.md#people-with-access-and-guests) |
| Two people typing in one note | [Not live; merged when it syncs](https://obsidian.md/help/sync/collaborate) | [Live](https://www.notion.com/help/collaborate-within-a-workspace) | [Live, with cursors](GUIDE.md#editing-at-the-same-time) |
| If the note changed since the agent read it | [Refused, when the agent sends the version it read](https://github.com/coddingtonbear/obsidian-local-rest-api#conditional-writes) | Not confirmed | [Refused, and the agent gets the current text](MCP.md#guide-for-agents) |
| Agent edits that wait for a person | Not confirmed | [Suggested edits, on Business and Enterprise plans](https://developers.notion.com/guides/mcp/tools-comments) | [Suggestions, accepted change by change](GUIDE.md#reviewing-what-agents-suggest) |
| Works without internet | [Yes, the notes are files](https://obsidian.md/help/data-storage) | [Pages you marked for offline use](https://www.notion.com/help/guides/working-offline-in-notion-everything-you-need-to-know) | [Pages you opened before, on a device with offline copies on](GUIDE.md#working-offline) |
| Price | [Free; Sync from $4 a person a month](https://obsidian.md/pricing) | Not confirmed; see [Notion's help page](https://www.notion.com/help/notion-mcp) | [Free, MIT](https://github.com/PROVE1352/inkling/blob/main/LICENSE); you pay for the server if you rent one |

## A. An Obsidian vault on your computer

Two ways, and you may not need MCP at all.

**Without MCP.** A vault is a folder of Markdown files. An agent that works on your computer, such as Claude Code, can read and change
them as files: start it in the vault's folder. Obsidian publishes [skills](https://obsidian.md/help/connectors) that teach
an agent its links, properties and canvas files:

```bash
claude plugin marketplace add obsidianmd/obsidian-skills
claude plugin install obsidian@obsidian-skills
```

**With MCP.** Use this for an app that cannot open files itself, or for search through Obsidian. The community plugin
[Local REST API with MCP](https://github.com/coddingtonbear/obsidian-local-rest-api) contains an MCP server:

1. In Obsidian, install and enable the plugin. Copy the API key from **Settings → Local REST API**.
2. Add it to Claude Code:

   ```bash
   claude mcp add --transport http obsidian https://127.0.0.1:27124/mcp/ --header "Authorization: Bearer <your-api-key>"
   ```

3. The plugin makes its own certificate. If the client refuses it, trust the certificate as the
   [plugin's README](https://github.com/coddingtonbear/obsidian-local-rest-api#rest-api) describes.

The server is part of the plugin, so Obsidian has to be open. Keep a copy of the vault before an agent writes in it; Git or any backup will do.

**Where it stops being enough:** when a second person needs the notes at the same time, or you want to reach them from claude.ai on the phone.

## B. Notion's own MCP server

```bash
claude mcp add --transport http notion https://mcp.notion.com/mcp
```

Then run `/mcp` in Claude Code and sign in. In other apps, look for Notion in the list of connectors. The agent sees what
you see in Notion.

Notion's older open-source server, `notion-mcp-server`, runs on your computer, but the notes stay at Notion all the same. Its
[README](https://github.com/makenotion/notion-mcp-server#readme) says that it is no longer actively maintained and points to the address above.

**Where it stops being enough:** when the notes must not be on somebody else's server. We found no edition of Notion that
you install yourself, so that means changing apps: [ALTERNATIVES.md](ALTERNATIVES.md) compares eight that you can install.

## C. Your own server

The example is Inkling, which we make. For others see [ALTERNATIVES.md](ALTERNATIVES.md); the steps are much the same. Inkling is a server that runs in
Docker and is used in the browser. It does not store notes as files, and it is not an offline app.

1. Install it on your computer. You need [Docker](https://docs.docker.com/get-docker/), running. On macOS and Linux:

   ```bash
   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
   ```

   On Windows, in PowerShell:

   ```powershell
   irm https://prove1352.github.io/inkling/install.ps1 | iex
   ```

   Press Enter at the question; that means this computer only. To read the script first, or to use Git instead, see the
   [README](https://github.com/PROVE1352/inkling#try-it-on-your-computer).
2. Write down the backup passphrase it shows, then open the link it prints and create your account.
3. In **Settings › Connections**, make an agent connection token (read and write, 7 days).
4. Add it to Claude Code, with the address the installer printed:

   ```bash
   claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <token>"
   ```

5. Ask the agent to make a page. In the browser it appears with "(via Claude Code)" next to your name.

Installed like this, it opens on your computer only. It makes a backup every night, on the same computer. For other people it needs an
https address: a server with a domain ([Deployment](../deploy/DEPLOY.md)), or a
[tunnel from your computer](OPERATIONS.md#21-a-tunnel-from-your-own-computer-045). With one, everybody signs in with their own account and no token is needed.

**Where it is too much:** for one person on one computer. You would be running a database for something a folder does.

## What was tried and what was read

The commands in C are the ones from Inkling's own guide, for version 0.45. A and B were put together from the documentation linked here on
31 December 2026 and were not run for this page.
