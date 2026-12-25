# 2905. Values nobody sees stay on the server

- Status: Accepted
- Date: 2026-12-25

## Context
A property that is removed leaves its values in the rows (`pages.props`), and a row moved to another database keeps the values it had
in the first one. That is wanted: the property can be put back with the same id, and a row moved back is as it was. But the answers to
a guest held all stored keys, so they held a removed text, the id of a person or of a row in a hidden database, and the values of a row
from a database that was never shared. The owner sees none of them on the screen, so they cannot know what they share. The same keys
were in the answers to API tokens, and in structure templates, which are used in other workspaces and downloaded as a file.

## Decision
- One function decides which keys of a row leave: `serveProps` (`collectionQuery/servedProps.ts`), the last step of every route that
  answers with stored values. **A guest** gets the values of the properties the database has now, nothing else. **A connection** (API
  token, MCP) gets those and the keys that belong to them (`via:`, `agent:`, `voted:`, `voters:`).
- **Structure templates** take the values of existing properties only, when they are saved and also when they are read
  (`dropGoneValues`), so templates saved by older versions are clean too. A page that is no row takes no values along.
- **Views** go to a guest, to a connection and into a template without conditions and form questions on removed properties. Such a
  condition decides nothing. For a guest, a person or a linked row in a filter is named only when one of their rows holds it. A
  rollup over a database they cannot open, or a formula that reads one, is compared with a value they see, chosen so that the
  view shows the same rows.
- **A connection that sends such a view back** does not remove what it was not shown: `keepUnseen` puts those conditions and questions
  back where they were. A person in the browser gets the whole view, and what they send replaces the whole view.
- **A guest with a single row of a database they cannot open** gets its title in relation cells. Rollups over that database stay
  empty for them, as opening the row does not show its values either, and the id of the database is not named.
- **A template file** also names no member, no row and no database outside the template: a relation out of the template is written
  without its target (import makes a text column of it, as before) and its rollups are left out; filters name rows by their `ref`, and a
  condition on a member or on a row outside is left out. A template used in its own workspace keeps them.
- The set of keys is made once per answer: 100,000 rows of 30 properties take about 20 ms (100 ms when every row has a value to
  cut), not 0.6 s.
- A guest of one row alone gets no values and no parent id back from `PATCH /pages/:id/props`.
- **A member's own app still gets the row as it is stored.** Nothing changes there: a member who may edit the properties can put a removed one
  back and read its values anyway.

Everything else reads cells through the property list and never had them: public pages and charts, exports, `query_rows`, `read_page`,
search and `find_context` (cells are not indexed), the change feed, notifications, webhooks, Slack, automations, calendars. A duplicated
database keeps the stored values like the original; they are cut when it is read. `collectionQuery/servedProps.db.test.ts` puts words in every place a value can
hide and looks for them in all of these answers, and in every text column of the database.

## Alternatives considered
- **Delete the values with the property**: removing one by mistake would lose them for good.
- **Delete them when a database is first shared with a guest**: the same loss, at a moment when nobody expects it.
- **Cut them for members too**: the web app reads cells through the property list and would not miss them, and a row moved out of someone's
  private database would no longer bring its old values into the answers other members get. Left for later.

## References
- apps/server/src/collectionQuery/servedProps.ts, guestView.ts, collectionRelations.ts, templates/structure.ts, templates/io.ts
- ADR 2146 (guests), 2731 (values a type change could not write), 2901 (votes)
