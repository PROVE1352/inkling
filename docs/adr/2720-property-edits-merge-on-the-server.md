# 2720. Property edits made at the same time are merged on the server

- Status: Accepted
- Date: 2026-12-25

## Context
`PUT /pages/:id/collection/fields` replaces the whole property list. Since [2613](2613-property-lists-carry-a-version.md)
agents send the version they read, but the web app did not: a dialog that was open while someone else saved wrote the
old list back, and an option added from a cell removed the option a colleague had just added (rows holding it went blank).

## Decision
- The request takes an optional `baseFields`: the list the edit started from. Under the row lock the server reads the
  difference between `baseFields` and `fields` as the change and applies it to what is stored (`fieldsMerge.ts`). The
  result is what the same edits give one after the other, and it passes the same checks (limits, relations, formulas).
- Different properties never conflict. Inside one property the name, each option (by id: name and color apart) and the
  rest of the settings are separate parts. The order is taken from the side that moved something.
- Only the same part changed differently, or a property removed here and changed there, is refused: 409
  `FIELDS_CONFLICT` with `conflicts: [{ id, name, current }]`. Nothing is written.
- The web app sends `baseFields` from the properties dialog, a new option in a cell, a paste and an import. After a conflict the
  dialog names the properties and offers "Save mine" (the same save, based on `current`) or cancel.
- Without `baseFields` nothing changes: a stale `baseVersion` is `FIELDS_CHANGED`, and neither means replace.

## Alternatives considered
- **`baseVersion` from the web app and a retry in the browser**, as agents do: the merge would live in every client, and
  the server stores only the hash of a version, not the list.
- **Keep old lists on the server** to merge from the version alone: a migration, for a list the client has anyway.
- **A conflict for any two changes of one property**: adding an option from a cell is common, and asking there would be noise.

## Consequences
- The body carries the list twice, so the route accepts 2 MiB.
- Two people who add an option with the same name get two options: they have different ids, and rows already hold them.
- API clients that send a whole list without `baseFields` still overwrite.

## References
- apps/server/src/fieldsMerge.ts, apps/server/src/routes/collections.ts, apps/web/src/lib/fieldConflicts.ts
