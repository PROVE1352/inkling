# 2880. `inklingctl edit` names the version its text is based on

- Status: Accepted
- Date: 2026-12-25

## Context
`edit` sent the last section version that `read` or `find` had printed in the same session, kept in `~/.inkling/seen/` under
the session id the agent app sets ([2622](2622-inklingctl-output-exit-codes-and-read-versions.md)). Claude Code gives a main agent
and its subagents one id. A reads a section, B changes it, A sends its older text: the remembered version is now B's, the
server sees no conflict and B's edit is gone. The same happens when a person changed the section and B only read it.
Reproduced with two processes in `cliAi.db.test.ts`.

## Decision
Nothing is remembered. Replacing a section takes `--base <v>`, the `v=` printed with the text that was changed. Without it
nothing is written, and the answer holds the current text and the command to run (exit 5). A small change needs no version:
`--find "old" --with "new"` ([2881](2881-find-and-replace-inside-a-section.md)) is checked by the text itself.

## Alternatives
- **An environment variable that tells subagents apart**: none is documented. `CLAUDE_CODE_CHILD_SESSION` was set in the
  subagent we looked at, but we do not know that it is unset for a main agent, and other apps have other variables.
- **A write forgets what others read**: B's edit is safe then, but B's read after a person's edit still counts for A.
- **Remember every version shown and refuse when there are several**: still wrong when A read through the MCP connection,
  of which the command knows nothing.

## Consequences
- An edit of a whole section costs about 10 more tokens, and one more call for whoever forgets the version.
- `read` of a whole page no longer asks for the outline first: one request less. A whole page prints no section versions.
- `INKLING_SESSION` has no meaning any more. It was never in a release.

## References
- apps/cli/src/ai/commands.ts, apps/server/src/cliAi.db.test.ts
