# 2670. A new database gets its first properties and views with the page

- Status: Accepted
- Date: 2026-12-25

## Context
`POST /pages` with `kind: 'collection'` always made Status, Assignee, Due and one table view. A caller that wanted anything
else sent a second request to replace the properties and more for the views. When one of those failed, a database with the
wrong properties stayed in the tree.

## Decision
- `POST /pages` takes `fields` and `views` for `kind: 'collection'`. Either may be left out, and then it is what it was: the
  answer and the stored rows of a request without them do not change. On another kind they are a 400.
- They are written in the page's own transaction. Nothing of a refused request stays: no page, no event, no counted bytes.
- **One set of rules.** The schema is that of `PUT …/collection/fields` and `POST …/collection/views` (at most 20 views), and
  `applyFieldsUpdate` checks and stores the properties for both routes: relation targets, two-way partners, formulas, one ID.
  A target the caller cannot see reads like a missing one. A two-way relation writes to the other database, so it takes the
  write gate and needs edit rights there. The definition counts as storage at once.
- **Guests** may still make a database under a page shared with them, but not define it (403 `GUEST_OUTSIDE`): the two
  routes above do not take guests either.

## Alternatives
- **A separate route** for databases: a second place for placement, limits, locks, agents' default page and webhooks.
- **`rows` in the same request**: a third way to write rows, next to the one that checks every value
  ([2643](2643-create-rows-all-or-none.md)). The screen that needs rows removes the page when they fail
  ([2672](2672-a-pasted-value-is-never-dropped.md)).

## Consequences
- Sub-items ("Parent item") link a database to itself, and its id is not known before it exists: they still need the PUT.
- `create_collection` (MCP) still sends two requests. It can move to this one.
