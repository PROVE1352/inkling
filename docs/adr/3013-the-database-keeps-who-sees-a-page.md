# 3013. The database keeps what is limited, and judges who sees it

- Status: Accepted
- Date: 2026-12-25

## Context
Pages are read by about 130 statements and written by about 40: made, moved, copied, restored, imported, split. A limit on a folder has
to hold for each page under it, at once and for every writer, including one written next year and one of the previous
release after a rollback.

## Decision
Migration 0077.

- `pages.scope` gets a third value, `limited`: in the shared section, with a limit on the page or above it. A trigger sets it on
  every insert and every change of `scope`, `parent_id` or `share_token`, whatever the writer says. It also takes
  the public link away. Another trigger settles what is under a moved page.
- `inkling_sees(page, person)` judges one page. `inkling_limits_hide(person)` gives the pages limits keep from a person, once per
  statement, for lists. `sight.ts` (3010) uses the first for single pages and people in columns and the second for lists.
- The change log rows of a page follow its scope. A limited page that is deleted for good leaves rows nobody is shown.
- The API still says `scope: 'shared'`, with `limited: true`.

**Fails closed.** Code that only knows `shared` and `private` finds neither in a limited page and shows it to nobody. A forgotten
statement is then a page missing for owners, which is noticed, and not a leak, which is not.

## Alternatives
- *A list of allowed people on every page.* Each role change would write each page under each limit.
- *Row level security.* The server uses one database user, and jobs without a request would all need a person.
- *Judging in the server, before each statement.* A statement that forgets it leaks.

## Consequences
- **Rollback to 0.29**: limited pages disappear for everybody, owners too, until the newer version runs again. Nothing opens
  (`pageLimitRollback.db.test.ts`). OPERATIONS has the statement that opens them for all on purpose. One exception: 0.29 shows the
  person who made a page the change log rows of it whatever its section, so the author of a limited page may read what changed there.
  The same holds in 0.35 for that author's own lists: activity, inbox, "later", team agents, and mail and push about the page.
- A workspace without a limit pays one lookup in an empty index. `scripts/page-limits-bench.ts`, 5,100 pages, against 0.29.1 on a Mac under heavy
  load: the page list took 88 to 179 ms (0.29.1: 102 to 282), one page 2 to 5 ms (5 to 7), a move of five pages 22 to 23 ms (30 to 41), medians of
  60. The spread is too wide for a number in PERFORMANCE; it shows no slowdown. With 95 limits (one run) the owner's list took 303 ms, a member's 49 ms.
