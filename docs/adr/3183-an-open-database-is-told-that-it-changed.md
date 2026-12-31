# 3183. An open database is told that it changed

- Status: Accepted (goes on from [3118](3118-an-open-database-asks-for-what-changed.md), [3125](3125-an-open-screen-is-told-that-something-changed.md),
  [3126](3126-a-change-is-told-to-those-who-may-know-of-it.md) and [3127](3127-a-tab-asks-rarely-only-while-it-is-promised-to-be-told.md))
- Date: 2026-12-31

## Context
Comments and the list of pages change on the screen when they change. Tables, boards, flows and databases inside a page asked every 15 s:
what a colleague or an agent wrote was seen after 7 s on average, and whenever anything in the workspace changed the server read each open
database whole for each person who had it open. 3125 left them out because an answer is made of more than its rows.

## Decision
- **One more kind, `rows`, on the inbox**: `{t:'changed', k:['rows'], db:[ids]}`. It names databases the person has open and says nothing of
  rows, numbers or people. The tab asks as before (`?since=`), with the person's own rights.
- **Who has it open** is known from the asking: a member who read a database, or a row of it, within seven minutes. A tab that is told asks
  every three minutes anyway. Nobody else is told, and changes of databases that nobody has open cost nothing more.
- **Rows somebody does not see.** A message would say that there are such rows, and when somebody works on them. So it is decided for each
  person, by the rule of 3126: told when a row changed that they see now or saw before in this database. For the private and the limited the
  same questions are asked of the same functions. Keeping such databases at 15 s for everybody would have been simpler; but the
  watch knows already which page changed and who sees it, so being exact costs a query only where a page is limited.
- **A link is a part of a row with readers of its own.** With a two-way relation, a link made in a hidden row is written into the row
  on the other side as well, without an edit there: that row's cells change in the database and look the same to whoever does not see the
  other. The watch therefore keeps the links of a row apart from its other cells. A change of links alone is told to those who see the row and
  one of the pages linked or no longer linked.
- **Page guests stay at 15 s.** What a guest sees depends on where in the tree a row is and was, and a mistake would show here (as in 3126).
- **What an answer is made of besides its rows** is looked at for the open databases only: properties, views, claims and open questions on rows;
  and the rows and properties of databases that a relation of an open one points to. One step is enough, since a rollup reads no other rollup.
  Votes keep their own message (2904), now for seven minutes after the last question instead of 45 s.
- **Not each time.** Everybody who is told reads the database whole on the server. The pause between two messages grows with what that takes
  for all who have it open, as measured on their last questions: reads may keep the server busy a tenth of the time, in a long run a
  twentieth. So one second for a small table, five for 1,000 rows and five people, and never more than the 15 s of before. The last change of
  a run is always told. A tab asks one question at a time.
- **Not under somebody's hands.** While a cell is open, a card or a bar is dragged or a write is on its way, the tab waits with the
  question, 15 s at most (`rowsNotices.ts`). An answer from before a write would put the old value back for a moment.
- **The ETag has a mark of the watch.** `workspaceVersion` is the newest `updated_at`. A write that began before another and ended after it does
  not move it, and the answer to the message would have been 304. The mark is moved for such a change, for a person only when they are told, so
  it says no more. Any other change leaves it alone: whoever wrote a cell has read the database by then, and their question is a 304.
- The board of team agents asks when one of the databases of its goals is announced, at most every 5 s, and every 30 s as before.

## What tells and what does not

| Change | Told |
|---|---|
| A cell, name, icon, place in the order, by a person, agent, automation, form, import, sheet sync, undo or a statement | yes |
| A row made, trashed, restored, moved in or out, deleted for good, limited or opened | yes |
| The text of a row, so only the time of its last edit | every 15 s at most |
| Properties, views and their settings | yes |
| A row or a property of a database shown in a relation or rollup; the other side of a two-way link | yes |
| A claim taken, given back or its connection revoked; a question on a row asked or answered | yes |
| A claim that runs out | the tab's own clock, as before |
| A vote | its own message (2904) |
| A person's role, or a limit on a page above | `{t:'access'}` (3015), which reads open databases again |
| A limited row deleted for good without the trash | owners and admins; the others within 3 minutes |
| The name of a person in a cell | within 3 minutes |
| A chart block in a page whose database is not open | as before, with the list of pages |

## Consequences
- An old tab, an old server, a line that is down and `SINGLE_INSTANCE=0`: 15 s as before (3127).
- Measured (docs/PERFORMANCE.md): somebody else's cell is seen after 1.1 s instead of 7.5 on average; a quiet minute has no request instead of 4. 200 cells in
  26 s with five people and 1,045 rows make 35 reads, not 1,000 and not 15; with 10,000 rows 15, as before.
- For each row of a workspace in use the watch keeps a digest of its cells and its links, for a row without links about 100 bytes.
- A database that is written to all the time with few rows is read more often than every 15 s, up to the shares above.
- A page limited in the moment after it was made could be seen by a look only as a limited one, and then nobody was told `access` (about one in
  forty at random moments, before this change as well). Now the look says that it does not know what the page was before, and the
  database is asked, as for a page no look has seen.
- Each read is still the whole database for each person (3118). Making one read serve several people would need the parts of an answer that
  are the same for all of them taken apart from the rest.

## Alternatives considered
- **A document per open database** for the message, as pages have one: something to load, store and guard for a line of text. The inbox is there.
- **Sending the changed rows**: relations, rollups, formulas and rights are made for each reader when they ask; the message would have to
  do all that for everybody.
- **A fixed pause**: right for one size of table only.

Two cases found in review: a page put in the trash counts as the newest change like in `workspaceVersion`, and somebody who comes back after seven minutes gets a new mark
instead of 0, which may be the one their screen has from before.

## References
- apps/server/src/liveRows.ts, liveChanges.ts (`tellRows`, `rowsPace`), routes/collections.ts (`collectionEtag`), votes.ts, routes/teamAgents.ts;
  apps/web/src/lib/rowsNotices.ts, liveNotices.ts, api.ts, teamAgentsApi.ts
- liveChanges.db.test.ts, rowsNotices.test.ts, liveNotices.test.ts; scripts/rows-notices-bench.ts
