# 2610. Where agent edits are reviewed, agents add to a database but do not change what is there

- Status: Accepted
- Date: 2026-12-24

## Context
The agent edit policy (docs/adr/1544-*) applies to page bodies: under `auto` and `review` a body edit becomes a
suggestion. Database writes went through unchecked. In a workspace set to "review everything" an agent could overwrite
any cell with `update_row` and remove properties with `update_fields`, while the `can:` line of `query_rows` said
`suggest`. Cells, properties and views have no suggestion form: there is nothing a person could accept.

## Decision
Under a policy other than `direct` (the workspace default, or a lock node's rule), for agent connections:

| Allowed | Refused with `PAGE_LOCKED` |
|---|---|
| new rows, with their values and links | changing the cells of an existing row (`update_row`), filled or empty |
| new pages with a body | removing a property or changing its type |
| new views | removing an option, pointing a relation elsewhere, turning two-way off |
| new properties and options, renames, colors, order | |

- The answer says which policy applies, that nothing was written, and to tell the user. `auto` refuses the same as
  `review`, as for `restore_version` and `split_page` (docs/adr/2577-*): the rules measure a section's text and cannot
  judge a cell.
- An empty cell of an existing row counts as an existing cell. An append to a page waits for a person too.
- `can:` of a database under a policy is `read,comment,add`, not `suggest`. `query_rows` explains `add` on the same line.
  Rows are documents: their page still says `suggest`, which is right for their body.
- The check is in the routes (`PUT …/collection/fields` compares the stored list with the new one in the
  transaction, `PATCH …/props`, `PATCH …/rows/batch`), so a new tool is covered. People and personal API tokens are
  not affected, as before.
- **A lock set to "agents: suggestions only" stays stricter.** It takes the edit right away, so agents can add nothing
  there either, and `can:` of a locked database is `read,comment` (it said `suggest`). A lock is a person closing one
  place; a policy is how a workspace works with agents. The same holds for a suggest-only connection
  (docs/adr/2040-*).

## Alternatives
- **Suggestions for cells.** The right end state for teams that review, but it needs a table, a review screen and
  conflict rules for cells. Refusing is honest until then.
- **Refuse every database write.** Adding rows is most of what agents do in databases, and undoing one is moving it to
  the trash.
- **Allow filling empty cells.** An agent cannot see from `can:` which cells it may write, and a person reviewing
  would not see the change anywhere.

## Consequences
- An agent that kept a status column up to date in a reviewed workspace now stops with a refusal. The owner can lock
  that database with "agents: edit directly", which overrides the workspace default.
- Renames, moves and trash still follow the lock only (POLICY-2).

## References
- apps/server/src/autoAccept.ts (`agentChangeRefused`), apps/server/src/collectionFields.ts (`takenAway`),
  apps/server/src/routes/collections.ts, apps/server/src/routes/editLock.ts (`agentContextFor`)
