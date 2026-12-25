# 2871. Agents see when a note was edited, and the section's own day

- Status: Accepted
- Date: 2026-12-25
- Amends: 0976 (provenance), 0937 (deterministic output), 2184 (search output)

## Context
`find_context` said who edited a page last, not when. When a note from September and one from December answer the same
question differently, an agent took the one on top. Rankers hardly use dates, and picking one for the agent hides the
other; readers who get both with their dates resolve most cases.

## Decision
- **find_context**: `edited by Mia via Claude 12-20`. The day is that of the change-log row that names the person. The log is kept
  30 days (`CHANGE_FEED_RETENTION_DAYS`); without a row the page's `updated_at` stands: `edited 2025-10-02`.
- **The section's own day when it is older**: `edited by Mia 12-20, section 09-03`. One new line at the end of a page must not
  make an old section look new. Its day is its last log row; without one, that of `page_added` if kept (its text came
  with the page), else `section earlier`: older than what the log still holds. Moving a section is not an edit.
- **read_page of sections** prints that day on a line under `can:`: `edited: 09-03`, `edited: before 12-20`, or by day for several
  sections. Not behind the version: clients read `v=…` at the end of its line. A whole page has `updatedAt` as before. **search** prints the page's day as the last field of a line; its JSON has `updated`.
- `MM-DD` in the current year (UTC), `YYYY-MM-DD` before. The text of an unchanged page changes once a year.
- The server instructions gain one sentence: if two notes disagree, report both with their edit dates. The server does not
  choose, reorder or hide by date.

## Measured
`mcpTools/editDates.db.test.ts`, sections of about 150 tokens: `find_context` 1,530 → 1,542 tokens (+0.8%), a section read 199 → 203
(+2.0%), `search` 299 → 315 (+5.4%: 2 tokens on a line of about 30). Together +1.6%.

## Consequences
- A typo fixed today makes a section new today: the date says when the text changed, not that it was confirmed. That is what
  verification marks are for (ADR 1842).
- `GET /api/pages/agent-context` answers with `editedAt`.

## Alternatives considered
- **Newer first in the ranking**: a day-old remark would outrank the decision it comments on.
- **Relative dates** ("3 months ago"): change every day and break prompt caches.
