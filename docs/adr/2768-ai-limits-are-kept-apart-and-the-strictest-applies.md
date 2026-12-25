# 2768. AI limits are kept apart by who set them, and the strictest applies

- Status: Accepted
- Date: 2026-12-25
- Replaces the storage part of 2760 and 2762 (before either was released)

## Context
The first version kept one level per page: the nearest one on the way up applied, and a section's level was copied onto
each page that stood in it. A review found three ways to end up more open than a person had set it, all from
**overwriting one row**:

- a connection stored `edit` on a page (allowed, since it changed nothing) and the limit a person later put on the parent did
  not reach that page;
- a member set the same level again, became the one who had set it, and could then take it away although an owner had set it;
- hiding a section and showing it again removed the limits its pages had of their own.

The copies were also slow: in a list of 2,000 pages a new page took 0.7 s and a section change 2.7 s, holding the tree lock.

## Decision
**A limit is a row of its own.** `page_role_access` has one row per page (or divider), layer and author:

| layer | written by | meaning |
|---|---|---|
| `person` | a person in the browser | the level chosen for this page or section |
| `ai` | a connection | a limit a connection set. Stored only when it takes something away |
| `kept` | a move | what limited the page at its old place, one row for each limit it left |

**What applies is what all of them allow together**: the page's own rows, the rows of its section, and the same for every
page above it. Two limits that do not contain one another leave `read`, as before. Nothing is overwritten by
something stricter, so taking a limit away brings back exactly what was there without it.

**The exception.** An owner or admin of the workspace can open one page (or one section) further than its place: the `person` row then
has `opens = true`, and limits from above other than `none` do not count for that page and what is under it. It is written only in the
browser, for a wider level than the place allows, and it is shown as such. Under a hidden *page* nothing opens. A page in a hidden
*section* can be opened on its own: a section is a part of a list, not a place that contains.
- It holds as it was made: a limit set above it later does not reach it, and it stays when its author is no admin any more or has left.
  They had the right then, and any owner or admin can take it back. Its author can still narrow it or take it back.
- It belongs to its place. It ends when the page moves to another parent (for a section: the page with the divider) or another section
  begins above it, and a copy of the page has none. A new divider that cuts an opened section, whoever draws it, starts without the
  exception: otherwise taking the exception back would leave the second half open. The web app says so when the line is drawn. A connection's change that would itself end one is refused: a person made it.
- A page that leaves an exception narrower than `edit`, or is copied from there, takes both along: the exception's level as a limit of
  its author, and the limits it was made to. Otherwise somebody who made it as an admin and is none now could move the page away, lift
  the limit that is theirs, and the admin's would be gone. After an exception that opened everything nothing is kept: the page was open.
- A page that gets into an opened section because it or the divider was moved, also the page the divider is moved to, keeps the limits that do not count there
  (`inkling_access_hold`), so a move opens nothing. New pages, and those that stand there when the section is opened, take its level.

**Who may lift a limit**: the person who set it, and owners and admins, as long as they may edit the page. The page's owner has no such
right, and neither has the person whose private page it is: any member can make themselves the owner or a shared page private, and
would lift an admin's limit that way. Setting the level that is there already stores it for this person too, so that the first one cannot
lift it alone. A member who lifts their own part leaves the rest.

**Why members make no exceptions.** For a while they could, over limits of their own: a member who had made a folder read-only could open
one page in it. But a limit of somebody else can come above that page afterwards, by a change of the limit, of a page above, of the
order or of an admin's own exception, and the member's exception then stood over a limit they had no right to lift. We tried to end such
exceptions wherever that could happen. Each place that was found led to another, and the check itself refused changes of connections
that had nothing to do with it. Without members' exceptions there is nothing to end. What they lose is a shortcut: they lift their limit
and set it on the pages that need it, or ask an admin. The dialog does not offer them a wider level and says so.

**Sections are pointers, not copies.** `page_sections (page_id, head_id)` says which divider with a level a page stands under. A
section's level is read through it, so changing it writes one row. The pointers change when the order does:
- in the database for a new page and for a new parent (a list sorted by title takes the strictest section, the app then places it
  exactly);
- in the app (`placePages`, one set-based statement) for order, pins, sorting, titles, dividers and restore. All of them take the
  tree lock before they read the list. A test lists the code that writes these columns.
- A page that leaves a section keeps its limits as `kept` rows, unless a person says it takes the level of its new place.
  A `kept` row goes away when the page is back under the same limit of the same author.

**The place of a divider belongs to people once a level is in the list.** Which section a *later* page lands in follows from where
the dividers stand, so a connection may not move, pin, rename, restore or re-sort a divider's page in a list where any divider
has a level, nor change the sort order of such a list, nor remove or trash a divider that has one. This rule stays
necessary with the new storage: pointers protect the pages that are there, not the ones to come.

**Evaluated when read.** Rows and parents of the pages asked for are read in one statement and folded in the server
(`aiRules.ts`). The hidden pages of a person are still one SQL walk. The database functions copy rows (what a page must
keep) and join two limits of the same author into one; what applies on a page is computed in the server only. A test
with random trees compares it with the SQL walk that finds the hidden pages.

## Alternatives
- **A stricter upsert** (keep the old author when nothing changes, never store what does not narrow). Fixes the three cases found, and leaves
  one row to hold two people's wishes: a member who narrows an owner's limit and takes it back has to restore what is no longer stored.
- **A computed level on every page.** Reads get cheaper by a join, and every change writes the whole subtree.
- **The nearest level wins, exceptions implied.** What a person set on a folder says nothing about the pages in it that have a level;
  each of them would have to be found and changed.

## Consequences
- A member who moves the divider or a page of a list can leave a limit on each page that only its author, an owner or an admin takes away,
  page by page. This is the safe side.
- `aiLimitsRandom.db.test.ts` takes random steps as a member, the member's connection and an admin's connection, with an admin changing limits
  and the member's role in between, and checks after each that no page is open further than what others set allows.
- On a private page with somebody else's limit its author asks an admin for more after moving it back to Shared.
- A level above a page now limits it even when the page has a wider one, unless an admin made the exception.
- `set_by` has no foreign key: an author who left still counts as "someone else", and a limit does not become anyone's.
- In a list of 2,000 pages a section change takes 72 ms and a new page 17 ms (docs/PERFORMANCE.md).
- Going back to 0.28 drops all limits: hidden pages are visible to AI connections again (docs/OPERATIONS.md).

## References
- apps/server/drizzle/0068_ai_access.sql, apps/server/src/aiRules.ts, apps/server/src/aiSections.ts, apps/server/src/aiAccess.ts
- 2591, 2598, 2760, 2762, 2763, 2764
