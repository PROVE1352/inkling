# 2640. Long pages answer read_page with their outline

- Status: Accepted
- Date: 2026-12-24
- Amends: 0928 (partial reads), 1043 (large page hint), 1540 (known versions), 1942 (outline lines), 1947 (baseVersion)

## Context
Counted on one person's agent sessions (52 sessions, 1,394 tool calls, sizes only): `read_page` returned 65% of all
characters, and 45 whole reads of pages over 8,000 characters alone returned 30%. `outline=true` was in the
description and rarely used. A whole read of a long page is paid once and then stays in the model's context for the
rest of the session, while most reads look for one thing. `read_pages` had the same problem in a batch: a long first
page took the whole budget, cut at its end, and the pages after it were only listed.

## Decision
- `read_page(pageId)` of a document whose sections add up to **more than 6,000 estimated tokens** answers with the
  outline (one line per section: anchor, tokens, version), a line that says it is the outline, and how to get the
  text: `section="§a"`, `"§a §b"`, `"§a/*"` (ADR 2641) or `full=true`. `maxChars` keeps meaning "the body, cut here", so
  a session that loaded its tool list before the update has a way to the whole text too.
- **Only where it pays**: the outline comes when outline + second call (150 tokens) + the section a random piece of text
  sits in (Σt²/Σt) are together at most half of the body. A page without headings, or with nearly all text under one,
  comes whole as before. Above 20,000 tokens the outline always comes; for a page without headings it says to use
  `find_context`, `maxChars` or `full=true`.
- An unasked outline has at most about 1,200 tokens: the deepest heading level that fits, `(+12 under it, ~3400 tok)` on
  folded lines, and for a flat log both ends. `outline=true` still lists every line.
- The answer is a function of the document alone (its sections and their estimates), so the bytes repeat (ADR 0937). The
  sum of `page_chunks.token_estimate` only decides which read runs first: a long page's body is no longer converted to
  Markdown for an answer that does not contain it.
- The outline's version is printed as `outline v=…`. `known=` accepts it without `outline=true`. `update_page` replace
  refuses it as `baseVersion` and says why: it proves nothing about the text.
- **read_pages** shares its budget (`context/readShare.ts`): pages that fit an equal share are whole and give back what
  they do not use; longer ones that still fit beside an outline for the rest are whole, in the order given; the others
  come as their outline (at most 600 tokens each); a long page without sections is cut at its share. REST
  `GET /api/pages/read` does this only with `outline=1`.
- Page resources (ADR 2001) keep handing over the whole page: a person picked that page to be attached.
- Permissions are the outline and export routes' own checks. An invisible page gives the same error as a missing one in
  every mode (`longPage.db.test.ts`), and the taint record counts an outline as a read of the page, as before.

## Measured
`scripts/agent-tasks-bench.ts`, the same simulated agent on the tree before and after: evaluation questions asked of
pages built from several evaluation pages. After an outline the agent reads the three sections whose anchors share most
words with the question in one call, then the next three, then the whole page. Tokens are `estimateTokens` of answers.

| job | before | after | calls before → after | right |
|---|---|---|---|---|
| one answer, English page of 15.9k tokens | 16,261 | 4,605 (−72%) | 1.00 → 2.42 | 24/24 both |
| one answer, Korean page of 9.2k | 9,399 | 4,522 (−52%) | 1.00 → 2.52 | 47/48 both |
| one answer, Korean page of 27.6k | 27,826 | 11,394 (−59%) | 1.00 → 2.64 | 43/44 both |
| edit one section, Korean page of 9.2k | 9,884 | 1,476 (−85%) | 3.00 → 3.60 | 5/5 both |
| three pages at once, a long one first | 8,076 | 1,034 (−87%) | 1 → 1 | same |
| one answer, short page | 269 | 269 | 1 → 1 | 73/74 both |
| **all of the page is needed**, English 15.9k | 16,207 | 16,781 (**+4%**) | 1 → **2** | |
| **all of the page is needed**, Korean 9.2k | 9,437 | 9,937 (**+5%**) | 1 → **2** | |

The question missed is missed on both sides. After six wrong picks the agent read the whole page in 26 of the 116
questions about long pages; those reads are in the numbers.

Where the limit is (the same bench with the limit at 1,500 tokens): saved tokens per question were 1,427 at 2.7k English,
2,258 at 4.0k, 4,323 at 6.7k; 744 at 2.5k Korean, 1,694 at 4.6k, 3,010 at 6.8k, for 1.2 to 1.5 more calls. A call also
makes the provider read the conversation again. With 40k tokens of cached context at a tenth of the input price, 15
later turns and output at five times the input price, 1.4 more calls cost about as much as 2,100 saved tokens. So a
limit of 4,000 breaks even at best for Korean, and 6,000 gains in both languages. These prices are an assumption; the
measured columns are not.

Server time of `read_page` on a 27.6k page, 40 calls: p50 82 → 17 ms.

## Consequences
- An agent that wants all of a long page needs one more call. The tool description says so up front.
- The simulated agent matches words. How a real model chooses from an outline was not measured.
- A client that calls `read_page` for a file copy must pass `full=true`.

## Alternatives considered
- **A cut body with "truncated"**: the agent pays for the start of the page, which rarely holds the answer, and still
  has no list to choose from.
- **8,000 characters as the limit**: 2,000 tokens in English, where the second call costs more than it saves.
- **Outline plus the first section**: helps only when the answer is in the first section, costs every read.
- **A limit per connection or workspace setting**: one more thing to explain; `full=true` covers the need per call.
