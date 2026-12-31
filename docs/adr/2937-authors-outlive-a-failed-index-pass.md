# 2937. Authors outlive a failed index pass, and waiting has limits

- Status: Accepted
- Date: 2026-12-25

## Context
ADR 2935 hands the authors of a change to its index pass. Four things were left:
- a pass that failed took its authors with it. The next pass found the text in its body and logged it as its own author's: what a person typed was the
  agent's again, and undoing the agent took it away;
- a page without an index (made by an import, or its last pass lost with the process) is indexed when it is opened. That pass was the opener's, so an agent
  that opened such a page had "made" all of it;
- `flushDocIndex`, which a write without a change waits for, waited until no pass of the page was left. On a busy page others keep coming;
- up to 8 bodies and 16 MB wait for each page, without a limit for all pages together.

## Decision
- **What a pass owes stays on record** (`owed` in `docIndexer.ts`), for the change log and the mentions separately, until a pass has written it. The next
  pass has both authors, and the rule for sections of ADR 2935 decides.
- **Indexing a stored body again is nobody's change** (`indexStoredBody`: at load, at boot, and when a read finds the index behind), unless its authors are on
  record. A load also does it when the index is behind the stored body, not only when there is none. The first row of a page names who created it.
- **A flush waits for the last pass that is due when it is called.** That one has everything stored before, the caller's own write included.
- **64 MB for the waiting bodies of all pages.** Over it, the two oldest bodies of the page that holds most are put together, again and again. One body of
  each page stays.

## Trade-offs
- Over the limit a section that a person and an agent both changed is nobody's, as with the limits of one page.
- The record of what is owed is in memory, for at most 2,000 pages.
- One body for each page can still be more than 64 MB when very many large pages are written at once. It was so before ADR 2935 too.

## Consequences
- Tests: `context/authors.db.test.ts` (a failed pass, a page without an index), `docIndexQueue.db.test.ts` (the flush, the limit).
