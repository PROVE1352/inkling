# 3011. One kit asks every reading way

- Status: Accepted
- Date: 2026-12-25

## Context
"This refactor changes nothing" and "nothing leaks" are both statements about every reading way, for every kind of
person. The AI leak test (2761) already asks every route, but as one connection and against one kind of hidden page.

## Decision
`sweepKit.ts` (tests only) builds a workspace with one page of every kind and place, each with a word of its own, and
asks **every** registered GET route, the POST routes that read and the public ones, as owner, admin, two members, guest,
outsider, API token, MCP connection and without signing in. `pagesIn` says which pages an answer tells about.
A route that is not in its tables of ids or exceptions is asked anyway, with ids of the right kind.

- `scripts/sight-compare.ts` prints all the answers. Read by two versions of the code from copies of one database, the
  two outputs are compared with `diff`.
- The leak test of limited pages (3012) asks the same kit and compares with an answer computed from the rules.

## Consequences
A new route is swept the day it is registered. The kit reads about 13,000 answers, so the comparison is a script and not
part of the test run.
