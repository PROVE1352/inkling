# 2613. The property list of a database has a version, and options are renamed by name

- Status: Accepted
- Date: 2026-12-24

## Context
`PUT /pages/:id/collection/fields` replaces the whole list. `update_fields` read the list, changed it and sent it back,
so a property a person added in between disappeared. It also had no way to rename an option: a new name in `options` is a
new option with a new id, and the rows that held the old one turned blank without a word in the answer.

## Decision
- `GET /pages/:id/collection` returns `fieldsVersion` (a hash of the stored list; not for guests), and the `PUT` takes an
  optional `baseVersion`: another version is 409 `FIELDS_CHANGED` with `currentVersion`, checked under the row lock.
  Without it the route works as before.
- `update_fields` always sends it. On a 409 it reads the list again, applies the same change to it and tries again, four
  times at most. A change that no longer fits (the property is gone) is the usual error.
- `change: [{ field, renameOptions: { "old": "new" } }]` keeps ids, colors and what rows hold. All names change at once,
  so two options can swap.
- An `options` list that leaves out an option some row still holds is refused, with the number of rows and both ways
  out (`renameOptions`, `removeOptions`). `removeOptions` and a type change were asked for, so they go through and the
  answer says how many rows are affected.

## Alternatives
- **Guess renames** (one name gone, one new). Wrong as soon as someone replaces one option with another.
- **Change the route to deltas.** The web app sends whole lists; the check gives tools the same safety now.

## Consequences
- The web app does not send `baseVersion` yet: two people editing the properties at the same moment is still
  last-write-wins. (Changed in 0.29: [2720](2720-property-edits-merge-on-the-server.md).)

## References
- apps/server/src/collectionFields.ts, apps/server/src/routes/collections.ts, apps/server/src/mcpTools/structureTools.ts
