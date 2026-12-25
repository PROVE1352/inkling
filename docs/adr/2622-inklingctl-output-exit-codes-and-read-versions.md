# 2622. Short output, exit codes, and edits checked against what was read

- Status: Accepted
- Date: 2026-12-24

## Context
What an agent reads from a command is paid for in tokens, and what it misunderstands is paid for in lost edits.

## Decision
- **`guide` replaces the tool descriptions**: 24 lines, about 520 tokens, against 13,500 for 49 tools. `tools <name>`
  prints one tool's arguments when a rare one is needed. `install-skill` writes the same text as a Claude Code skill or a
  marked part of `AGENTS.md`; an existing file is changed only after a question or with `--force`.
- **Answers are the server's text**, except where one line says it all (`new`). `<untrusted_content>` stays, also in
  `--json`, in files and around CSV on the screen. Only a CSV file written with `--out` has no markers, because it would
  not be a CSV; the line that reports it says that cells are data. `--out` prints size, tokens and path.
- **Exit codes**: 2 arguments, 3 sign in, 4 not allowed, 5 conflict, 6 limit, 7 not found, 8 server not reached. MCP has no
  status, so they come from the error code in the text. A suggestion ends with 0 and `Not written: …` (`"written": false`
  in JSON): the server took it, and a person decides.
- **Unknown options are errors**, and an empty body writes nothing: `broken | inklingctl edit …` must not clear a section.
- **`edit` is checked against a version.** First it was the one a file per session remembered; since
  [2880](2880-inklingctl-edit-names-its-version.md) the caller names it with `--base`, or sends the text to change with
  `--find`. If the section changed, the server refuses and its current text is shown (exit 5). `read <page>` answers a
  long page with its outline like any other client gets it ([2640](2640-long-pages-answer-with-their-outline.md));
  `--full` and `--out` give all of it.

## Alternatives
- **Fetch the current version in `edit`**: always succeeds, and overwrites what nobody looked at.
- **Different exit code for a suggestion**: agents retry what looks like a failure.

## Consequences
- Cells come from `query_rows`, which cuts them at 200 characters. `rows` says how many were cut.

## References
- apps/cli/src/ai/commands.ts, errors.ts, guide.ts
