# 3182. The screen says where an agent wrote a moment ago

- Status: Accepted (extends [1627](1627-section-marks-from-the-change-log.md), [3100](3100-a-row-says-which-agent-is-at-work-on-it.md))
- Date: 2026-12-31

## Context
Somebody has a page open while an agent of theirs, or of somebody else, works in it. A claim says that an agent means to work somewhere; that it wrote something was a small mark with the name of the app, the same after a minute and after a week.

## Decision
- For a minute after the server has the change, the mark beside the section reads "Your Claude Code, just now" or "Bob's Claude Code, just now". In a database the row says the same, in the place of the claim.
- Only what was written. That an agent reads something is not shown, to anybody. No cursor, no movement, no "thinking": the server does not know such things.
- Sections take it from the marks they had (`section-provenance`), rows from a list in memory of the rows agents changed within a minute, which is added to rows the reader gets anyway. Nothing new is sent or asked for: open screens hear of
  a change as before (ADR 3125), and the mark goes with a timer of its own. A page guest reads "An AI agent, just now".
- By the reader's clock, like claims.
- On a phone a row says only "just now": the name of the row needs the room. Whose agent it was stays in the tooltip and for screen readers.

## Consequences
- A second change of a section within 30 seconds may show late: marks of sections are fetched again at that pace.
- After a restart rows say nothing about the minute before it.
- What an AI does in a person's own browser is that person's work to the server, and shows no mark.
- The ETag of a database moves when a mark comes and when its minute is over, only for readers who see that row (`recentEditsMark`): moving for everybody told that
  the database has a row one does not see, and that an agent wrote it.
