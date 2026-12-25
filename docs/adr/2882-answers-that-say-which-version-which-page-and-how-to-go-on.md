# 2882. Answers that say which version, which page, and how to go on

- Status: Accepted
- Date: 2026-12-25

## Context
Seven weeks of agent sessions on one machine showed calls lost to answers that left something out: five edits were sent with
the version of an outline, five of twelve `read_pages` calls with a budget of 30,000 were cut by the client, and an agent was
told that "this connection" had read suspicious text it had never seen, because another session of the app had read it.

## Decision
- **An outline prints `outline v=…`** always, not only when it was not asked for. Sent as `baseVersion` to `patch_section(s)` or
  `update_page`, it is refused with that reason instead of "changed since".
- **`read_pages` takes at most 20,000 tokens.** Claude Code cuts a tool result at 25,000 of its own count. REST callers that ask for up
  to 30,000 get 20,000. A page without sections that had to be cut says how much is missing and how to read all of it.
- **The refusal of a suggest-only connection** names the page (8-character id) that limited it last and the minute it was read, and
  says that another session or subagent may have read it. The page is named only if the connection can see it now; the
  title and the text never are. When a connection is limited does not change.
- **The server instructions** name the calls agents did not find: `find`, `patch_sections`, `create_rows`, taking a task from a
  board, and files through `inklingctl`. Claude Code shows a model only tool names and these instructions before it picks a
  tool. The sentences on `changes_since`, comment threads and `list_pages` made room; the tools describe themselves.

## Alternatives
- **Limit only the session that read the text**: the server sees one connection and cannot tell sessions apart.
- **A text cut in the middle, with an offset to go on**: sections already do that for every page that has headings.

## Consequences
- Server instructions 515 → 475 estimated tokens; `tools/list` 13,041 → 13,101 with `find`.

## References
- apps/server/src/mcpTools/outline.ts, agentTaint.ts, context/readShare.ts, mcp.ts
