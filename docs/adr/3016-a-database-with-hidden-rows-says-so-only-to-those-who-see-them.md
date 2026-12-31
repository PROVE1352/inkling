# 3016. A database with hidden rows says so only to those who see them

- Status: Accepted
- Date: 2026-12-25

## Context
A database everyone sees can have a row only some roles see. Two people then read different counts, sums and charts from the
same page, and take it for a fault. Saying "3 rows are hidden" would explain it, and tell that they exist.

## Decision
- People who see less are told nothing. Their counts, sums, charts, relations and rollups are made of the rows they see (rule 5 of 3012).
- People who see such a row get one line above the database: "Some rows are only for some people. Counts and sums can
  differ from person to person." They are the ones who quote a number to others. A folder says it for its pages.
- A limited page says who sees it ("Only for Execs"). The line opens the share dialog. Pages with a limit of their own have a small mark in
  the sidebar.
- What cannot be done because of hidden pages is refused with a sentence that says why and who can (3014). It does tell that there is
  something, to a person who may edit the page; a silent half would lose data.

## Consequences
- Two people comparing numbers find the reason with the one who sees more.
