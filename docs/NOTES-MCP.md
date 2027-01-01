# Connect AI to your notes: Obsidian, Notion or your own server

한국어: [NOTES-MCP.ko.md](NOTES-MCP.ko.md).

To let an AI agent such as Claude Code, Codex or Cursor read and edit your notes, you usually use MCP, a standard way for AI apps to
work with outside tools and data. There are three main ways to do it, depending on where your notes are stored and how many people use them.

## Short answer

- **You work alone on one computer:** keep your notes as local files, as Obsidian does, and connect the AI directly. There is no server to
  look after, and your notes work offline. A server such as Inkling would only get in the way.
- **You already use Notion:** connect Notion's official MCP server. There is nothing to install.
- **Several people each connect their own AI, and the data should stay on your computer or your team's server:** run a notes app that has an MCP server built in.

Whichever you choose, what the AI reads is sent to the company that provides it. "Local" describes where the notes are stored. It does not
mean that what you give the AI stays on your computer. Obsidian makes the same point in its [connector documentation](https://obsidian.md/help/connectors).

## The three side by side

Checked on 31 December 2026. Every cell links to its source. Where we found none, it says "Not confirmed".

| | Obsidian vault, local MCP | Notion's MCP | Your own server (Inkling) |
|---|---|---|---|
| Where notes are stored | [Markdown files in a folder on your computer](https://obsidian.md/help/data-storage) | [Your Notion workspace](https://developers.notion.com/guides/mcp/overview) | [A database on the computer or server where you installed it](../deploy/DEPLOY.md) |
| What to install | [The app and a community plugin](https://github.com/coddingtonbear/obsidian-local-rest-api#quick-start) | [Nothing](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Docker, and the server that runs in it](https://github.com/PROVE1352/inkling#try-it-on-your-computer) |
| How the AI signs in | [An API key from the plugin](https://github.com/coddingtonbear/obsidian-local-rest-api#mcp-clients) | [OAuth in the browser](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [OAuth](MCP.md#claude-code), or [a token](MCP.md#apps-that-cannot-sign-in-agent-connection-tokens) on a plain `http://` address |
| Use from claude.ai or your phone | [No: those connect from Anthropic's servers and cannot reach your computer](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | [Yes](https://developers.notion.com/guides/mcp/get-started-with-mcp) | [Only if the server is reachable from the internet over HTTPS](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |
| Several people | [Shared vault through Obsidian Sync, up to 20 people, all with the same permissions](https://obsidian.md/help/sync/collaborate) | [Yes, with Notion's permissions](https://www.notion.com/help/notion-mcp) | [Yes, with roles and per-page permissions](GUIDE.md#people-with-access-and-guests) |
| Editing at the same time | [Not live; merged when it syncs](https://obsidian.md/help/sync/collaborate) | [Live](https://www.notion.com/help/collaborate-within-a-workspace) | [Live, with cursors](GUIDE.md#editing-at-the-same-time) |
| If a note changed after the AI read it | [The write is refused if the AI sent the version it read](https://github.com/coddingtonbear/obsidian-local-rest-api#conditional-writes) | Not confirmed | [The write is refused and the AI gets the current text](MCP.md#guide-for-agents) |
| Reviewing AI edits before they apply | Not confirmed | [Suggested edits, on the Business and Enterprise plans](https://developers.notion.com/guides/mcp/tools-comments) | [Suggested edits. You choose which changes to apply](GUIDE.md#reviewing-what-agents-suggest) |
| Offline use | [Yes, the notes are files](https://obsidian.md/help/data-storage) | [Pages you marked for offline use](https://www.notion.com/help/guides/working-offline-in-notion-everything-you-need-to-know) | [Pages you opened before, on a device with offline copies on](GUIDE.md#working-offline) |
| Price | [Free. Sync from $4 per person per month](https://obsidian.md/pricing) | Not confirmed; see [Notion's help page](https://www.notion.com/help/notion-mcp) | [Free, MIT](https://github.com/PROVE1352/inkling/blob/main/LICENSE); server hosting costs extra |

## A. An Obsidian vault on your computer

There are two ways, and you may not need MCP at all.

**Without MCP.** A vault is an ordinary folder of Markdown files. An AI agent that runs on your computer, such as Claude Code or Codex, can read and
edit the files directly. Just start it in the vault folder. Obsidian also provides official [skills](https://obsidian.md/help/connectors) that teach agents how to
write its links, properties and canvas files.

```bash
claude plugin marketplace add obsidianmd/obsidian-skills
claude plugin install obsidian@obsidian-skills
```

**With MCP.** Choose this if your app cannot open local files, or if you want to use Obsidian's search. The community plugin
[Local REST API with MCP](https://github.com/coddingtonbear/obsidian-local-rest-api) includes an MCP server.

1. In Obsidian, install and enable the plugin. Copy the API key from **Settings → Local REST API**.
2. Add it to Claude Code:

   ```bash
   claude mcp add --transport http obsidian https://127.0.0.1:27124/mcp/ --header "Authorization: Bearer <your-api-key>"
   ```

3. The plugin uses a self-signed certificate. If your app cannot connect because of it, trust the certificate as the
   [plugin's README](https://github.com/coddingtonbear/obsidian-local-rest-api#rest-api) describes.

The server runs inside the plugin, so Obsidian has to stay open. Before you let an AI write to your vault, make a copy with Git or another backup.

**When this is not enough:** you need to edit the same notes with someone else in real time, or you want to reach them remotely, for example from claude.ai on your phone.

## B. Notion's own MCP server

```bash
claude mcp add --transport http notion https://mcp.notion.com/mcp
```

Then run `/mcp` in Claude Code and sign in. In other AI apps, look for Notion in the list of connectors. The AI can access only what you can
see in Notion.

Notion's older `notion-mcp-server` runs on your computer, but your notes are still on Notion's servers. Its
[README](https://github.com/makenotion/notion-mcp-server#readme) says it is no longer actively maintained and points to the address above.

**When this is not enough:** you cannot keep your notes on someone else's server. We found no version of Notion that you can host
yourself, so you would need a different tool. [ALTERNATIVES.md](ALTERNATIVES.md) compares eight that you can.

## C. Your own server

The example here is Inkling, which we develop. [ALTERNATIVES.md](ALTERNATIVES.md) lists other tools, and installing them works much the same way. Inkling
is a web-based server that runs in Docker. It does not store notes as local files, and it is not a fully offline app.

1. Install it on your computer. [Docker](https://docs.docker.com/get-docker/) has to be running. On macOS and Linux, run:

   ```bash
   curl -fsSL https://prove1352.github.io/inkling/install.sh | bash
   ```

   On Windows, paste this into PowerShell:

   ```powershell
   irm https://prove1352.github.io/inkling/install.ps1 | iex
   ```

   When it asks a question, press Enter. This means you will use it only on this computer. To read the script first or install with Git, see the
   [README](https://github.com/PROVE1352/inkling#try-it-on-your-computer).
2. Write down the backup passphrase it prints, then open the link and create your account.
3. In **Settings › Connections**, create an agent connection token (read and write, 7 days).
4. Add Inkling to Claude Code. Replace the address with the one the installer printed.

   ```bash
   claude mcp add --transport http inkling http://localhost:3000/mcp --header "Authorization: Bearer <token>"
   ```

5. Ask the AI to create a page. It appears in your browser with "(via Claude Code)" next to your name.

Installed this way, Inkling can be reached only from this computer, and backups are saved on the same computer every night. To share it with other people, you need an
HTTPS address. You can install it on a server with a domain ([Deployment](../deploy/DEPLOY.md)) or
[open your own computer through a tunnel](OPERATIONS.md#21-a-tunnel-from-your-own-computer-045). Everyone then signs in with their own account, so you do not need tokens.

**When this is too much:** you work alone on one computer. You would be running a database server for something a folder can do.

## What was tried and what was read

We checked the commands in C against the Inkling 0.45 documentation. A and B are based on the official documents linked above, read on
31 December 2026. We did not run them for this page.
