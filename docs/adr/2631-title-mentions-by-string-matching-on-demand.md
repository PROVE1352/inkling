# 2631. Title mentions: string matching, brought up to date when asked

- Status: Accepted
- Date: 2026-12-24

## Context
38 % of a sample of pages write another page's title without a link. The right panel's "Unlinked mentions" finds
them for one page with an ILIKE per title (ADR 0755). The graph needs them for
every page at once, and must not present them as links.

## Decision
**Matching** (`titleMentions.ts`), no model: text and titles are compared as words (NFKC, lower case), whole words
only, with a Korean particle allowed after the last one. Aliases count as titles. Left out: titles under 5 letters
(4 in Korean, Chinese and Japanese), dates and numbers ("2026-12-24", "3주차 회의"), titles of database rows, a title
inside a longer one that also matches, a title that several pages have, and a title found in more than 20 texts or
3 % of the pages. A pair that is linked or parent and child is not also a mention.

**The last two rules are applied per viewer**, among the pages that person sees. If a private page of someone else
took part, a mention would vanish because of a page that must stay unknown.

**Kept in memory, not stored** (`mentionIndex.ts`): per workspace, which title stands in which text. It is brought up
to date when a question comes: the first one reads every text in batches and yields between them; later ones compare
`page_texts.updated_at` and read only changed texts, and look a new title up through the trigram index. These are raw
facts over all pages; `graphMentions.ts` is their only reader and filters them by the viewer's node set.

**Shown as a guess**: dotted in the graph (on by default, a switch turns it off). A mention counts for no degree,
colour or group, and a page that is only mentioned still counts as unlinked.

## Alternatives considered
- **A table written by the indexer**: a rename or a new page would have to look at all other texts during a store, and
  a migration and backfill would be needed, for something most workspaces never ask.
- **An ILIKE per title**: about 1 ms each, seconds for a few thousand pages.
- **Part of `GET /graph`**: the first reading would hold the graph up. `GET /workspaces/:id/graph/mentions` is asked
  after the graph is drawn.

## Measured
`scripts/graph-mentions-bench.ts`, Postgres 16 in Docker (shared_buffers 128 MB), laptop shared with other test runs:

| pages (characters) | first reading | longest event-loop pause | nothing changed, p50 | one page renamed, p50 | memory |
|---|---|---|---|---|---|
| 2,623 (5.9 M) | 419 ms | 17 ms | 10.6 ms | 12.2 ms | 1.6 MB |
| 5,123 (11.3 M) | 796 ms | 17 ms | 18.1 ms | 22.5 ms | 3.2 MB |
| 15,123 (33.3 M) | 2,421 ms | 35 ms | 51.6 ms | 51.1 ms | 8.2 MB |

The trigram probe of a new title needs the index plan forced (`withSsdPlanCosts`, ADR 0755): left to the planner it
scanned every text at 5,000 pages (307 ms instead of 22).

Graph view with 2,623 pages and 749 mentions, headless Chromium 1360 x 900: 33.3 ms a frame while the layout settles
with and without mentions (p95 50.0 and 33.4), 16.7 ms while zooming in both.

## Trade-offs
- After a restart the first question of each workspace reads its texts again. At most 40 workspaces are kept.
- A text cut in the index (over 200 KB) is searched as far as it is indexed.
- One process, like the other in-memory state.

## References
- apps/server/src/titleMentions.ts, mentionIndex.ts, graphMentions.ts, routes/graph.ts
- apps/web/src/components/graph/graphEngine.ts, graphModel.ts
- apps/server/scripts/graph-mentions-bench.ts
