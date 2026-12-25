# 2761. A page hidden from AI answers like a page that does not exist

- Status: Accepted
- Date: 2026-12-25

## Context
"AI cannot read it" is worth little if a title, a count, a backlink or an error tells that the page is there. There are
some 170 GET routes and 50 tools, and new ones come with every release.

## Decision
- The hidden set (pages with level `none` and everything under them) is part of the two gates every read passes:
  `visibleTo` and `pageInRangeSql`. Asked for by id, a hidden page gives the same status and the same body as an unknown
  id, for reads and for writes.
- Whether anything is hidden from a token's person is read with the token itself. When nothing is, no SQL is added. When
  it is not known, the filter is on.
- Changes outlive pages in the change log, so a hidden page that is deleted for good leaves its id in
  `page_role_hidden_gone`; its log rows stay hidden.
- Relation properties whose database is hidden name no database (as for guests, 2146). Sent back, they are stored as they
  were; removing a two-way one is for a person, because its other half is in the hidden database.
- **What is made from a hidden page is hidden.** A row template made from a hidden row has `ai_hidden` and is not in the list, not by
  id, not the default for a connection. A page or row a person makes from it, or from a template of a hidden page, starts hidden, and
  the person is told, with a button that opens it. The flag is set when the template is made: one made before the row was hidden stays
  open, because its text may have been changed for others since, and the dialog says so.
- **What points to a hidden page says so to nobody.** A log that splits itself (`rotation`) with a hidden current subpage has none for a connection, which gets a new
  one with the plain title. Titles are compared only with those the connection sees: a "(2)" would tell of the other. The default
  place of new pages is left out when it is hidden or outside the token's subtree. A view filter that names a hidden row
  carries the nil uuid, and is put back when the view is saved.
- **Counted without them.** `find_context` ranks by how rare a word is. For a connection some pages are hidden from, or that
  reaches one subtree only, the counts are over the pages it can read, so the order of the visible pages does not tell a word of the
  hidden ones. The same goes for the page and byte counts of `usage`. Without a limit the queries are what they were.
- A change of a property's type is refused when it would rewrite a row the connection may not edit (the count of a Votes property
  is written to every row), or drop links to hidden
  rows. Taking away an option or a property follows the same rule, for the rows that hold a value.
- Results kept in memory and ETags carry the access version, so an answer from before a page was hidden is not reused.
- Trash, move, restore, duplicate, export, split and save-as-template of a page that has hidden pages below it are refused
  with `AI_PARTIAL_TREE`. The message says that a part is not open to AI, not how many pages or which.
- Vault sync and `inklingctl pull` must not take a hidden page for a deleted one. `GET /workspaces/:id/sync/changes`
  answers `complete: false`, and the CLI then leaves the files of missing pages alone unless they are listed as trashed. A
  CLI that does not send `withheld=1` gets 409 `SYNC_CLIENT_OUTDATED` in such a workspace instead of a list. The export
  carries `X-Inkling-Partial: 1`, and `pull` keeps the local files the zip does not have.
- `aiAccessLeaks.db.test.ts` calls every GET route and every tool with the ids of a hidden page and of what hangs on it. A
  route or tool that is not in its tables fails the test.

## Alternatives
- **403 for a hidden page.** Friendlier, but an id from an old conversation would confirm that the page is still there.
- **A filter per route.** One forgotten route is a leak nobody notices.

## Consequences
- What still shows: text a person typed in a visible page (the words of a link too), templates and row templates saved before the
  page was hidden, public share links, files with no page. What a connection read before cannot be taken back, and an AI that
  drives the person's browser is the person.
- **That something is hidden can be guessed**, though not what it is:
  - gaps in the numbers of an ID property, and in `sortOrder`: a new page gets the highest one of its list plus 1000. The number stays
    as it is stored, because a client works out a place from the numbers of two neighbours and sends it back
    (`PATCH /pages/:id { sortOrder }`); a number made up for the connection would put the page somewhere else;
  - refusals: `AI_PARTIAL_TREE`, another type, an option or a property taken away (also in `fields/check`, which is asked without
    changing anything), and the dividers of a list. They say that a part is not open to AI, not what or how many;
  - vault sync and export: `complete: false` and `X-Inkling-Partial: 1` are there so that a hidden page is not taken for a deleted one;
  - an ETag that changes although nothing the connection sees did: it follows the whole workspace;
  - a file id that exists is answered some microseconds later than one that does not. Ids are random, so there is nothing to try;
  - a connection that knows the id of a deleted Votes property and adds one with that id and with names learns whether somebody voted
    while names were hidden, also on hidden rows.
- Hiding an instruction page takes it away from agents as well.

## References
- apps/server/src/aiScope.ts, apps/server/src/tokenRange.ts, apps/server/src/aiAccessLeaks.db.test.ts
- apps/cli/src/commands/sync.ts, apps/cli/src/commands/pull.ts
- 1200, 1301, 2146
