# 3270. An invite link leads to connecting an AI

- Status: Accepted
- Date: 2027-01-01

## Context
People who came in with an invite link saw a workspace of notes. That their own AI can work in it was said in the settings and in the getting started list, and they did not find it. Connecting Claude Code took a command, then `/mcp`, a choice and Authenticate inside the app.

## Decision
- After `/join/:code` somebody whose AI is not connected is asked "Which AI do you use?" on a screen of its own, `/w/:id/connect-ai`. Six choices and "Start without AI"; then the one way for that app; then a first task to copy.
- **The server decides who is asked**, in the answer to the join (`askAi`), with one conditional update that also records it (`aiAskedAt` in the onboarding state). So two joins at once ask once, and nobody is asked twice, on any device. Not asked and not recorded: onboarding off, trial accounts, an AI that connected or signed in before, all AIs of this person blocked in this workspace, two-step verification still to do. Guests come by another link.
- **The app picked is in the address** (`?app=`). A reload keeps it, Back returns to the choice, and the link opens the same step on another computer. Leaving takes the screen out of the history.
- **Connected means signed in, here.** The checklist and the toast wait for the first request of an AI (ADR 2390). `claude mcp login` promises no such request, so this screen goes on when an app has exchanged its code for a key (`agentSignedIn`, the same query as before). A token made by hand does not count: it exists before anything uses it.
- It asks every 5 seconds, every 30 after ten minutes, and nothing while the window is in the back; it asks at once when the person comes back to it.
- **The first task** names a board only when it has a task that is to do, held by nobody and waiting for nothing, and that the reader's AI may see (`GET /workspaces/:id/first-task`, read in the scope of an AI). Else the sentence asks for a summary of the workspace.
- **Commands** come from `buildMcpConfig`, which the settings use too:
  - Claude Code: `claude mcp add --scope user … && claude mcp login inkling`. The default scope is the folder the command ran in: somebody who pastes it in one folder and works in another would find nothing connected. `login` came with 2.1.186. PowerShell before 7 has no `&&`: `; if ($?) { … }`. Adding a name that exists ends with 1 (tried with 2.1.358) and `login` does not run; the fold under the command says what to do then, and has the older way.
  - Codex: `codex mcp add inkling --url …` opens the sign-in by itself when the server offers one (its source) and replaces an entry of the same name.
  - Cursor: its install link with the entry of `mcp.json`. ChatGPT and Claude: three steps and the address.
- **What cannot work is not a button and says why**, from the address alone: Claude and ChatGPT connect from their own servers (Claude to port 443 only), and Claude Code sends no sign-in over `http` except to this computer. A public name behind a VPN cannot be told apart.
- **Phone**: no terminal, and no Cursor. For those apps the screen gives its own link to open on a computer, and goes on when the AI connects there. A phone is told by its system, not by the width of the window.
- **The invitation** is copied with a line of text by default, in both places: it is pasted into a chat, where a bare link does not say that an AI is wanted. The link alone is a second button under Members, and stands there to select.

## Alternatives considered
- The question over the workspace, as a dialog: the intro plays there for a new account, and the page behind asks for attention.
- `--scope user` for Claude Code: it would work in every folder, not only where the command is run. Left as it was; the line over the command says where to run it.
- Recording "asked" when the screen is shown: one more request, and two tabs could both ask.

## Trade-offs
- Somebody who closes the tab right after joining is not asked again. The getting started list and the settings stay.
- The steps of ChatGPT and Claude are theirs and change; they are from their documentation on this date, not tried against this server.

## References
- https://code.claude.com/docs/en/mcp, https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md (2.1.186)
- https://github.com/openai/codex/blob/main/codex-rs/cli/src/mcp_cmd.rs (`run_add`)
- https://developers.openai.com/api/docs/guides/developer-mode, https://support.claude.com/en/articles/11175166
- https://cursor.com/docs/context/mcp/install-links
- ADR 2020 (the settings), 2380 and 2390 (onboarding, when an agent counts as connected)
