# MCP or a command line: tokens for the same jobs

한국어: [MCP-VS-CLI.ko.md](MCP-VS-CLI.ko.md).

An AI agent can reach a notes app in two ways: through its MCP server, or by running a command in the shell. People say
that MCP costs more tokens. We had both for the same app, so we did the same jobs both ways and counted.

## Short answer

- **Reading and small edits cost about the same.** Finding a section and reading it: 513 tokens through MCP, 510 on the
  command line. The answers are the same text.
- **Files are the big difference.** Making a page from a 50 KB file on the disk: 25,835 tokens through MCP, 44 on the command
  line. Through MCP the model reads the file and writes it out again as an argument; a command only names the file.
- **The tool list costs less than people think, if your client loads tools when it needs them.** 842 tokens per session
  instead of 13,591. Claude Code [does this by default](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search).
- **The command line is slower per call:** 117 ms against 10 ms for a small call.

So: an agent with a shell that moves files, rows or attachments should use the command line. An app without a shell, such as
claude.ai, needs MCP and loses little on reading and editing.

## The numbers

Estimated tokens in the model's context, for what it writes and what it reads together. Calls are MCP / command line.

| Job | MCP, all 49 tools listed | MCP, tools loaded when needed | Command line |
|---|---|---|---|
| Fixed cost per session | 13,591 | 842 | 542 |
| Find, then read one section (2 / 2 calls) | 513 | 1,248 | 510 |
| Read and replace one section (2 / 2) | 377 | 1,229 | 338 |
| New page, 5 KB the agent writes itself (1 / 1) | 1,384 | 1,671 | 1,319 |
| New page from a 5 KB file (2 / 1) | 2,670 | 2,957 | 44 |
| New page from a 50 KB file (2 / 1) | 25,835 | 26,122 | 44 |
| 200 rows from a CSV file (3 / 2) | 9,277 | 10,115 | 112 |
| Attach a 100 KB image (2 / 1) | 68,340 | 68,574 | 70 |
| All of it in one session | 121,987 | 111,732 | 2,979 |

In the middle column each job also pays for the definitions of the tools it uses. In the last row they are counted once.

## How it was measured

- **What:** Inkling 0.29, its MCP server and its command line program `inklingctl`, on the same server with the same pages. December 2026.
- **Counted:** everything that has to be in the model's context for the job. That is the tool arguments or the command line, the
  answers, and a local file when the model must see it before it can copy it into an argument.
- **Tokens are estimated** with one estimator on both sides, not counted by a model's own tokenizer.
- **One run.** The outputs are the same every time. The times are the median of 21 calls; nearly all of the 117 ms is Node starting.
- **Not counted:** the client's own wrapping of a call, and the description of the shell tool.

The script is in the repository, so you can run it again: `apps/server/scripts/cli-vs-mcp-bench.ts`. It needs an empty
PostgreSQL database that you can throw away. The full table is in the [performance log](PERFORMANCE.md#mcp-and-inklingctl-for-the-same-jobs-029-adr-2624),
the reasoning in [ADR 2624](adr/2624-tokens-of-the-cli-and-of-mcp.md).

## What the numbers do not show

- **Prompt caching.** A client that caches the prompt pays less for the tool list after the first turn, so the 13,591 hurts less than it looks.
- **Images.** The estimator counts base64 as four characters a token. Real tokenizers need more, so 68,340 is a lower bound.
- **An edit without reading first.** The command line prints the section before it changes it, so there it costs more, not less.
- **Other programs.** This is one app. A command that prints long output, or an MCP server that takes a file by its path, will come out differently.
- **0.29 had 49 tools; 0.47 has 50.** The fixed cost was not measured again for this page.

## What to do about it

1. **Let the client load tools when it needs them.** That took the fixed cost from 13,591 to 842 without changing anything on the server.
2. **If it cannot, list fewer tools.** Inkling's `?profile=core` lists 32 tools: 8,080 tokens instead of 13,591
   ([tool profiles](MCP.md#tool-profiles)).
3. **Give an agent that has a shell the command line** for files, tables and attachments
   ([how to set it up](https://github.com/PROVE1352/inkling/blob/main/apps/cli/README.md)). It works under the same permissions as MCP: read-only connections,
   locks and review rules apply to both.
4. **Read a section, not the page.** This saves more than the choice between the two. When Inkling's agents went from
   searching and reading whole pages to [one call that returns the matching sections](PERFORMANCE.md#retrieval--mcp), the mean per question fell from 2,254 tokens to 624, on a
   test set of 5,000 pages.
