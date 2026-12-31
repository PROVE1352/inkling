# 3121. The Markdown of one state of a page is made once

- Status: Accepted
- Date: 2026-12-27

## Context
People go through a page's versions one by one, about ten requests a minute, and each comparison converted the old version and the current
page again, though a version never changes. An agent asks for six reads at once; each converted the same page, one after the other in one
process, and everybody else's requests waited until all were done.

The worst mistake here would be to give one person what was made for another.

## Decision
`md/stateMarkdown.ts` keeps the Markdown of whole pages (500 texts, 16 MB, 10 minutes) and lets calls for a text that is being made wait for
it. What keeps readers apart is the key, not a rule somebody has to remember:

- **Current page**: a digest of the very bytes the caller holds. To ask, a request must have passed the permission check and read the
  page. The text depends on nothing but those bytes and the notation.
- **Version**: page id and version id. Asked after the check of the page, and the row is looked up each time, so a removed version is gone
  and a version of another page is not found.

Used by whole reads in the agents' notation (`read_page`, `read_pages`), the preview and the comparison. Everything that differs from reader
to reader is added later, to the reader's own answer: chart numbers, names of database views, claims, `can:`, warnings. Exports that write
current names of link targets or charts as tables depend on the reader and are not kept.

These conversions stop between pieces of about 40 blocks and let other requests run. A cut is only made between two lines of text that stand
alone, where the pieces put together are the whole. Writers convert in one go as before: they compare the open document before and after.

## Alternatives considered
- **Page id and version number as the key**: right today, but the next caller that forgets the check before asking would leak, and an open
  page has edits its stored version does not know of.
- **Keep the finished answer per person**: safe, but six agents of six people would still make it six times.
- **Keep the decoded blocks**: they are objects that callers change, and decoding is 5 of the 280 ms.

## Consequences
- The text of a page can stay in the memory of the process for ten minutes after the last read, as with the results of `find_context`.
- The limits on what a connection may read count as before, whether the text was kept or not (ADR 3060).
