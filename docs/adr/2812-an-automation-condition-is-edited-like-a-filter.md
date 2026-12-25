# 2812. An automation's condition is edited like a view's filter

- Status: Accepted
- Date: 2026-12-25

## Context
The server has always taken an automation condition as a filter tree (all / any, NOT, one level of groups,
ADR 2142, 2243). The settings screen only edited a flat "all of" list. A rule with "any" made through the API
showed "kept as it is" and could only be cleared.

## Decision
- The rows of the view filter move out of `ViewSettings` into `FilterTree`, used by both. The operators per
  type and the rules for what is stored are pure functions in `lib/filterTree.ts`.
- Saving a rule looks for a condition without its value in groups too. A checkbox condition nobody touched is
  stored as the "unchecked" it shows; before, the rule was refused with a message about a missing value.
- The view filter behaves and stores as before; its selects got names for screen readers.

## Consequences
- Conditions made elsewhere can now be read and changed on the screen, so an edit replaces them.
- Tests: `lib/filterTree.test.ts` (web); the runner's side is covered by `automations.db.test.ts`.
