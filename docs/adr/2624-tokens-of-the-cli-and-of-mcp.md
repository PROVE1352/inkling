# 2624. What the same jobs cost through inklingctl and through MCP

- Status: Accepted
- Date: 2026-12-24

## Context
The reason for the AI commands ([2620](2620-inklingctl-ai-commands-go-through-mcp.md)) is that they cost an agent fewer tokens. How many, and for which work?

## Measurement
`apps/server/scripts/cli-vs-mcp-bench.ts` does each job through `tools/call` and through the built CLI, on the same server
and data, and counts what has to be in the model's context: what it writes (arguments, command line, heredoc) and what it
reads (answers, output, and a local file it must see to copy it into an argument). Estimated tokens
(`context/tokens.ts`) on both sides, one run; the outputs are deterministic. Calls are MCP / CLI.

| | MCP, all 49 tools | MCP, core (32) | MCP, tools loaded when needed | inklingctl |
|---|---|---|---|---|
| Fixed per session | 13,591 | 8,080 | 842 | 542 |
| Find, then read one section (2 / 2 calls) | 513 | 513 | 1,248 | 510 |
| Read and replace one section (2 / 2) | 377 | 377 | 1,229 | 338 |
| New page, 5 KB the agent writes itself (1 / 1) | 1,384 | 1,384 | 1,671 | 1,319 |
| New page from a 5 KB file (2 / 1) | 2,670 | 2,670 | 2,957 | 44 |
| New page from a 50 KB file (2 / 1) | 25,835 | 25,835 | 26,122 | 44 |
| 200 rows from a CSV file (3 / 2) | 9,277 | 9,277 | 10,115 | 112 |
| Attach a 100 KB image (2 / 1) | 68,340 | 68,562 | 68,574 | 70 |
| All of it in one session | 121,987 | 116,698 | 111,732 | 2,979 |

"Loaded when needed" is a client that lists tool names and fetches a definition for each tool a job uses; the
definitions are counted in every row and once in the last one.

## What it says
- **Files, rows and attachments** are where the CLI saves: their content does not pass through the model.
- **Reading and small edits cost the same per job** (about 10% apart at most), because the answers are the same text. The CLI only saves
  the fixed part: 13,000 tokens against a client that lists every tool, 300 against one that loads them when needed, plus
  the definitions.
- **The CLI is slower per call**: 117 ms against 10 ms for a small call (median of 21), nearly all of it starting Node.
- The CLI used more tokens in none of these jobs. It does when an agent edits a section it has not read (the section is
  printed first), and a session that never touches the notes pays 46 tokens for the skill's description.

## Limits of the comparison
- Clients that cache the prompt pay less for the fixed part after the first turn.
- The MCP side of the 200 rows uses one `create_rows` call ([2643](2643-create-rows-all-or-none.md)); with one `create_row`
  each it was 25,220. What is left is the CSV read once and the rows written once as JSON.
- The estimator counts base64 as four characters a token; real tokenizers need more. The image row is a lower bound for MCP.
- The shell tool's own description and the client's wrapping of a call are counted on neither side.

## Decision
Recommend inklingctl to agents that have a shell and MCP to apps that do not. Both stay complete.
