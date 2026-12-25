# 2722. View settings are saved one by one

- Status: Accepted
- Date: 2026-12-25

## Context
`PATCH /collection-views/:id` replaces the whole `config`, and the web app sent every setting it knew with each change. One
person widening a column while another set a filter lost one of the two.

## Decision
- The request takes `configPatch`: the settings that change. A key replaces that setting, `null` removes it, an absent key stays
  as stored. `columnWidths` goes column by column (`null` removes one width). The server applies it to the stored settings
  under the row lock and checks the result.
- The web app sends only the difference between the view it showed and the one it wants.
- `config` replaces everything as before, for older apps and API clients. Sending both is a 400.

## Alternatives considered
- **Three-way merge like properties ([2720](2720-property-edits-merge-on-the-server.md))**: a setting changed twice is a matter
  of taste, not of data; the last one wins and no question is worth asking.
- **`null` inside `config`**: older servers and clients would read it as a value.

## Consequences
- The same setting changed by two people at once is still last-write-wins. For lists (hidden properties, sorts, filters) that is the
  whole list.

## References
- packages/shared/src/index.ts (`viewConfigPatchSchema`, `patchViewConfig`), apps/server/src/routes/collections.ts
