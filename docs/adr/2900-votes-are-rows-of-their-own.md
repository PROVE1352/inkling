# 2900. A vote is a row of its own, not a value in the cell

- Status: Accepted
- Date: 2026-12-25
- Amends: 2140 (automatic values), 2730 (changing a property's type)

## Context
Choosing among 67 topics took one checkbox column per person and a page that counted them. A checkbox is also anyone's to tick.
A "Votes" property (`votes`) has to survive two people pressing the same cell at once, and nobody may write another person's vote.

## Decision
- **Table `row_votes`** (row, database, property id, person, hidden, time), unique per row, database, property and person. `props` never holds a vote, so
  everything that writes `props` (cells, batch, paste, import, forms, templates, automations, sync, restore, duplicate) cannot make,
  change or copy one. There is no code to forget: the only writer is `PUT /api/pages/:id/votes/:fieldId` (2901).
- **The cell reads as a number.** `votes` joins the automatic values: `props[<id>]` is the count, filled in from the table wherever rows
  are served, so sort, filter, group, charts, formulas and exports treat it like `ID` or a number. For the web app two keys lie
  next to it: `voted:<id>` (mine) and `voters:<id>` (member ids in the order they voted; never for hidden names, 2902).
- **What stays and what goes**

| | |
|---|---|
| Row in the trash | its votes are kept, and count toward nobody's limit until it is back |
| Row moved out of the database | its votes stay with the database they were cast in: not counted elsewhere, back when the row is |
| Row deleted for good | votes deleted |
| Row or database copied, template | no votes; a closed vote is open in the copy |
| Person leaves the workspace | the vote counts, without a name |
| Account deleted | the vote counts, `user_id` becomes null |
| Property deleted | the votes stay unread in the table, like the values of any deleted property |
| Votes → number, text | the count |
| Votes → any other type | empty. The votes stay and are back when the type is |
| Any type → votes | no votes are made. The old values are kept beside the cell (2731) and come back with the type while nobody has voted |

- A vote is not an edit: no `updated_at`, change feed entry, notification, webhook, automation or row version.
- Merging existing per-person checkbox columns into a vote is **not** done: it would cast votes in other people's names. It needs each
  person's consent and is left for a later release.

## Alternatives considered
- **An array of ids in `props`**: two presses at once lose one, every writer of `props` would need a guard, and the names would leave
  through each reader of `props`.
- **One `props` key per person** (`vote:<field>:<person>`): merges safely, but the other two problems stay.
- **A count column on `pages`**: quicker to read, and wrong as soon as one path forgets it. `fillVotes` (voteRead.ts) reads the votes of an
  answer's rows in one statement, and none when the database has no votes property. Every reader goes through `fillAuto`, which has to
  be told what of the votes the reader may see.
