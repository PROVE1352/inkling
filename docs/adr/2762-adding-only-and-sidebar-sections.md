# 2762. Adding only, in a set form, and levels for a sidebar section

- Status: Accepted
- Date: 2026-12-25

## Context
People want an agent to keep a log without touching what is there, and want one line in the sidebar to say "below this, AI
sees nothing".

## Decision
- **append** allows a new sub-page or row, and text at the end of the page (`update_page` with mode `append`, the content
  route). Everything else on existing text is refused with what is possible instead.
- A form can be set: **dated** (each addition starts with a heading that names a date; a new page has it in the title),
  **list** (list items only), **template** (exactly the headings of a chosen template, copied when it is set). It is
  checked on the parsed blocks before anything is written. The refusal says what is missing.
- A divider (2598) can carry a level. Each page that stands under it points to it (`page_sections`, 2768), and so do pages that
  come in later. The page's own limits count together with the section's.
- **Nothing widens by itself.** Moving a page, taking it out of the trash, or a parent deleted for good keep what
  limited the page before (a trigger on `pages.parent_id`, so every path is covered). Order changes and dividers only
  narrow. A person who moves a page is asked whether it takes the level of the new place (`aiAccess: 'follow'`), and one who moves or removes a line about the pages it left (`openToAi`, by id: only
  the pages that were named in the question).
- A page that kept a stricter level than the section it now stands in is not opened with that section.
- A new subpage of a log that splits itself is a place to add to like the log: the text goes in, and its form is checked against the
  log's. A heading inside a list item is refused in the form **template**.
- A new divider starts with the limits of the section it cuts, not with an exception made there (2768). A copy gets the levels of its original,
  what limited it from above included; one a connection makes and would not see is refused. Copied alone (`subpages: false`), a page
  with hidden pages below is copied without a word about them. A copy is a finished page, so it is no addition: where AI may
  only add, a connection does not put one.
- In a list sorted by title the database cannot tell the section of a new page, so it gets the strictest one until the server has placed it.
- A page a connection creates in a list whose last section is hidden goes to the end of the open part, not into the
  section where the connection would lose it.

## Alternatives
- **Working out the section at read time.** Order and dividers would be part of every permission check, and dragging a
  line would open pages silently.

## Consequences
- Removing a divider leaves its pages as they were. Opening them again is a choice of its own.

## References
- apps/server/src/aiFormat.ts, apps/server/src/aiAccess.ts, apps/server/drizzle/0068_ai_access.sql
- 2591, 2598, 2760
