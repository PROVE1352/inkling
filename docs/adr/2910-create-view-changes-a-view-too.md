# 2910. create_view changes a view too, one setting at a time

- Status: Accepted
- Date: 2026-12-25

## Context
An agent could add a database view but not change one: to sort or hide a column it added another view next to the old
one. It could not see the views either; their names came up only in the error for a wrong one. Since ADR 2722 the server
takes a patch of a view's settings (`configPatch`), so a change no longer writes over what someone else just set.

## Decision
- `create_view` takes `view`, the name or id of a view of the collection. Then only what is passed changes: `name`, the keys of
  `config` (`null` clears one), `chart`, `form`. `type` and `name` are needed for a new view only; a view keeps its type.
- Names work as for a new view. A flat `filters` list and a `filter` tree replace each other, since the tree wins when both
  are stored (ADR 2142). Of a form, settings that are not passed stay, its closing date among them.
- The answer names the settings as they were (`before: {…}`, with property names): a view has no version history, so this is
  the way back.
- `query_rows(describe=true)` lists the views with their settings in the form `config` takes, without column widths.
- Rights are those of `PATCH /api/collection-views/:id`. Two additions there, for connections only:
  - Where agent edits wait for a person (a policy other than direct), changing or removing an existing view is refused, as
    stored cells and properties are (ADR 2610). Adding a view stays open.
  - While a form has a public link, a question for another property is refused (403 `FORM_PUBLIC`): it would show the
    property's name, help text and options to anyone with the link. Every question the view stores counts, not only those the
    public form shows: one for a person property is left out there today and appears the day the property becomes text.
  - For the same reason a question for an id that no property has is refused (400), on new views too, and
    `PUT /api/pages/:id/collection/fields` refuses a connection's change after which a public form would ask for more (a
    question a person stored waits for its property). Of the other writers of properties, imports and templates make
    new databases, a sheet sync adds columns under new ids, two-way relations are never public, and automations
    change cells only.
- A `PATCH` with nothing a view can change is a 400. It was a 500 before 0.29 too.

## Alternatives
- A separate `update_view`. Its arguments repeat those of `create_view`: about 230 tokens in every session's tool list
  against 24 for one more argument.
- Settings replaced as a whole. The agent would have to read all of them first and could undo a person's change.
- Removing views. There is no trash or history for them; an agent can rename one and tell the person.

## Consequences
- `create_view` is annotated destructive now, so a client that asks before such tools asks for a new view too.
- The name says "create". The description's first sentence says both.
