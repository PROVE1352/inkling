# 3172. The order of tasks is a relation of a database to itself

- Status: Accepted
- Date: 2026-12-31

## Context
A board said what there is to do and who has it, not what has to be done first. Coordinators wrote "after TASK-3" into the text of a row, where
neither the server nor a person at the board could use it, and agents began work whose basis was not there yet.

## Decision
- A one-way relation of a database to itself may be marked `comesAfter`, as the parent item is marked `subItems`: the rows that have to be done
  before this one. One per database. No new table and no migration; links, history, undo, copies and templates treat it as the relation it is.
- "Done" is the first select property with an option that means done (`taskStateOf`), as on every board of tasks. A database needs neither IDs nor
  sub-items to have an order.
- The server refuses a loop with 400 `FLOW_LOOP`. Changes of parent and order in one database take one lock, so two links that would close a
  loop together cannot both get in. Undo leaves such a cell out. A property becomes the order only
  when its cells, as they are after the change of type, do not go round: also one that was text or gone in between.
- Rows in the trash, rows moved to another database and rows the writer cannot see count for loops: they can come back with their links, and a loop would stop all agents for good. The refusal is the
  same whatever the loop goes over.
- The template of the task board has the property and a flow view. A database made before is not changed: its flow view offers to add what is missing
  with one press.
- `create_rows` takes titles of rows in the same call, so a plan with its order is one call. The route gets their numbers (`after`).

## Alternatives considered
- **A table of dependencies**: a second place for something a row says, with its own rights, history and export.
- **A two-way relation** ("blocks" and "blocked by"): each link is written twice, and the second row changes for everybody who has it open.
- **Kinds of order** (starts with, ends with): nobody asked, and each is one more thing an agent can get wrong.

## Consequences
- A person who is refused a link although no loop is to be seen learns that some row they cannot see is in between. Not which, nor how many.
- A link over a row that is in another database now is refused too, until the cell that names it is written anew.
- The properties are read before the transaction of a write to cells. A link written in the moment in which a relation is made the order is not checked.
- Two people who change what comes before the same row in the same second overwrite each other, as in every relation.

## References
- packages/shared/src/taskFlow.ts, apps/server/src/collectionQuery/rowFields.ts, apps/server/src/rowTemplates.ts
