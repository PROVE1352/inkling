# 2794. Write tools name the `inkling:` lines they dropped

- Status: Accepted (amends [1500](1500-agent-markdown-notation-for-custom-nodes.md))
- Date: 2026-12-25

## Context
Agents make charts, database views, buttons and columns with `<!-- inkling:… -->` lines. A line with a mistake was dropped
like any HTML comment and the tool answered "done", so the agent reported a chart that was not there.

## Decision
- The parser reports each line it does not take, with its number and the reason, and the properties it leaves out of a block
  it keeps. The same code decides and explains.
- `wrapWrite` adds the report to the answer of every write tool that got Markdown: as `dropped` when the answer is a JSON
  object, else as a text block of its own. At most ten lines. Nothing is added when everything was taken.
- The write still goes through: refusing it would throw away the text around the line.

## Alternatives
- **Refuse the write**: a page read with a line this server does not know could not be written back.
- **Report it from the REST routes**: people's editors do not send these lines; only agents read the answer.

## Consequences
- Lines that only inform a reader (`chart-data`, `view-info`) and lines in code are not reported.
- A page embed of an id nobody can open is taken as written, as before.

## References
- apps/server/src/md/notation.ts (`droppedNotation`), apps/server/src/mcpTools/droppedLines.ts
