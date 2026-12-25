# 2901. People vote for themselves, in the browser

- Status: Accepted
- Date: 2026-12-25
- Relates to: 1201 (routes tokens may not call), 1251 (levels), 0970 (edit lock)

## Decision
- **Only a signed-in browser session votes.** `PUT /api/pages/:id/votes/:fieldId` takes `{ "voted": true | false }` and nothing about a
  person: the vote is the session's. The route is in `SESSION_ONLY`, so API tokens, MCP and OAuth connections, and `inklingctl` are refused.
  An agent can make the property, add the rows to choose from, change the settings, close the vote and read the counts.
- **Who: a member who may comment on the row.** Voting takes part without changing the content, as commenting does. A locked database
  can therefore still be voted in: the organizer locks the list and people choose. A member with "view" does not vote.
- **Not guests** (the choice is the members'), **not visitors** of a public page. Both see counts at most, never names.
- The settings belong to the property, so whoever may edit the properties changes them. Where agents' edits wait for a person, an agent
  may not change the settings of an existing vote (2610).

## Consequences
- An owner or admin cannot remove someone's vote. A vote cast by an account that was removed later counts (2900); to start over,
  delete the property and add a new one.

## Alternatives considered
- **Anyone who may edit the row**: locking the list, the first thing an organizer does, would end the vote.
- **A token that votes for its person**: a page an agent reads could ask it to vote.
