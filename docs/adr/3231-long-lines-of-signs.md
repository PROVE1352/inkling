# 3231. Very long lines of signs are read in one pass

- Status: Accepted
- Date: 2027-01-01

## Context
Saving a page with a 100 KB line of `[` took the server about 40 s for each time it reads the text, and a suggestion reads it more than once. JavaScript runs on one
thread, so every other request waited as long. It was so in 0.47.1 too.

The time is in `@blocknote/core` (`markdownToHtml`). At each `[` it reads on to find the matching `]`; without one it reads to the end of the text, and again from the next
`[`. Stars, underscores, `~~` and backticks do the same. Looking at the other rules showed more of the kind:

- `/^\s*\|(.+\|)+\s*$/` tries every way to split a row. For a row without its last `|` under a line of text the time doubled with each cell, so that a wide table typed in a hurry was enough.
- The rules for headings, for spaces at the end of a line and for empty lines in a list read a long gap again from each of its characters.
- Quotes inside of quotes, or HTML elements inside of elements, some thousands deep, take minutes or all the memory in JSDOM and ProseMirror.
- A paragraph of thousands of styled pieces is written slowly: the exporter asks a fragment for its `childNodes`, and JSDOM then renews that list at each node that leaves.

## Decision
The rules are changed where they are, in `patches/@blocknote__core@0.51.4.patch`:

- `Ends` holds, for one text, where each bracket, delimiter and run of backticks has its end. It is filled in one pass when it is first asked. The conditions are those of the code before.
- The regular expressions that could split a line in many ways are written so that there is one way. They accept the same lines.
- Quotes and nested inline marks are read to a depth of 100, HTML elements to 1,000. What is deeper is text. How deep HTML is has to be known before it is parsed, so `shallow` goes
  through its tags once and keeps the open ones by the rules of a browser: an `<a>`, a `<p>` or an `<li>` without an end is over where the next begins, an end tag does not reach
  out of a block, and what stands in quotes, comments and scripts is no tag. JSDOM pays for each node by its depth, so after much of that (10,000 nodes at depth 100) no more are
  made deeper than 100.
- The exporter compares the first and the last child instead of counting them.

Apart from the patch, one insertion into a paragraph that changes its marks more than 2,000 times is not done character by character: the content of the block is swapped,
as past the budget of ADR 2550. Yjs walks to the place from the start of the paragraph for each of them.

**Not chosen: to find such lines in `md/editor.ts` first, and to escape them.** The guard has to know where a fence, a table, a list or raw HTML begins exactly as the reader does, or it puts
backslashes into somebody's code; and it has to guess a limit, above which a real text loses its links. With the rules changed a long line needs no limit and is read as before; the only
limits are the depths above, and only what is deeper is read differently. The patch is also what the web app uses, so pasting is covered. What speaks against it is the upkeep, as with the patch that was there already: it is keyed to
the version, and `longLines.test.ts` does not come to an end without it.

## Consequences
- All ways in have it, for all of them read with this package: saving, suggestions and their preview, MCP, Markdown and zip import, sync, templates. The clipper reads HTML and gets the depth limit
  (it had one of 400 before). Public forms do not read Markdown.
- The same result as before: 9,404 texts (the 882 Markdown and HTML files of this repository, the strings of its tests, two joined texts of 200 and 600 KB) give the same blocks and the same Markdown
  again; 23 million random texts give the same HTML. Only what nests deeper than the limits differs, or what `shallow` counts as deeper: against the tree parse5 builds of random tags
  without order it is at times off by a factor of two. It changed nothing in the 112 HTML files and 5,840 converted texts it was tried on.
- Not covered: inline elements that are never closed and differ in an attribute (`<font>` in old pages) are opened again by the HTML parser in each paragraph after them.
- `pnpm install` is needed after the update, as with each change of a patch. Only the ESM build is patched; nothing here loads the CommonJS one.
- Not changed: an ordinary text costs about 1 ms a block, so 100 KB of short paragraphs and lists (4,400 blocks) still hold the thread for about 4 s, and a list of 30,000 one-letter items much longer.

## References
- patches/@blocknote__core@0.51.4.patch, apps/server/src/context/sectionPatch.ts (`INSERT_MAX_RUNS`); md/longLines.test.ts, context/replaceBudget.test.ts
- ADR 0882 (pinned editor), 2550 (budget of a replace), 3121 (long pages in pieces)
