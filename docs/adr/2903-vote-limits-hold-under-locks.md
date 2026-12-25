# 2903. Vote limits and closing hold for requests at the same time

- Status: Accepted
- Date: 2026-12-25

## Decision
Settings (`votes` on the property): several choices (default) or `single` (one vote a person), `max` (votes a person, 1–1000; none = no limit),
`anonymous`, `closed`. A vote runs in one transaction:

1. the write gate (1071), so a lock or a role changed meanwhile is seen;
2. the database's property list `FOR SHARE`: saving properties takes it `FOR UPDATE`. A vote is counted before the vote closes or refused after it;
3. an advisory lock on database, property and person: one person's presses go one after the other, other people's do not wait;
4. the count of my votes on live rows of this database, then the insert or delete.

A row in the trash or moved elsewhere uses no vote, so its voters are not stuck. When they vote again and the limit has no room for both,
the vote on the row that is away is taken, oldest first: its return cannot bring anybody over the limit.

- `single`: voting for another row takes the earlier vote back in the same transaction. No error, no second press.
- `max` reached: `409 VOTES_LIMIT`. Taking a vote back always works while the vote is open. Lowering `max` or turning `single` on removes
  nobody's votes.
- `closed`: `409 VOTES_CLOSED` for voting and taking back. Opening it again is the same switch.
- 120 requests a minute per person (2660).
- The body says the state wanted, not "toggle": a repeated request changes nothing.

## Alternatives considered
- **A unique index for `single`**: the setting can change on a property with votes, and an index cannot count to `max`.
- **Locking the row's page**: everybody voting for a favourite would wait for each other and for edits of that row.
