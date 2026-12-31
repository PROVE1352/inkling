# 3063. Agents pick a task out of ten, not the first one

- Status: Accepted (changes the recipe that came with ADR 0929's server instructions)
- Date: 2026-12-25

## Context
The server instructions told agents to take a task with `query_rows(filter="Status = Todo", limit=1)` and `update_row` with its version. Of
several agents only one gets a row; that has always been right. But with `limit=1` all of them are shown the same row, and one
of them gets it each time. Three workers do not notice. Twenty workers with 60 tasks spent most of their calls on being refused and ran into
the 300 calls a minute of their connection.

## Decision
The recipe says `limit=10`, pick one at random, and query again when refused. The same in `inklingctl`'s guide and in the example skill. The
server instructions are not longer than before.

## Alternatives considered
Simulated workers (no model), 20 workers and 60 tasks, see docs/PERFORMANCE.md:
- **When refused, take another one of the ten already shown**: saves the query, but the list is old by then and most of it is taken.
- **The first of ten, the next when refused**: everybody goes down the same list.
- **A tool that hands out the next task**: one call less, a new tool for every session to load. Not before this recipe turns out to be too
  little.
- **The server shuffles the rows**: the same call would answer differently each time (ADR 0937).

## Consequences
- An answer has up to ten rows instead of one, about 40 tokens each.
- A model does not choose at random the way the simulation does. With a coordinator that hands out the tasks nothing changes.
