# 2765. Where agent edits wait for a person, agents do not trash, move or rename either

- Status: Accepted
- Date: 2026-12-25

## Context
With the workspace policy "review" or "auto" an agent's text became a suggestion and its cell edits were refused (2610),
but it could put the same page in the trash, move it or rename it. "Suggest" had two meanings.

## Decision
- One meaning: **what is already there changes only through a person.** Under "review" and "auto", trash, restore, move and
  rename by an agent are refused with `PAGE_LOCKED` and the policy as the reason, as cell edits are.
- Adding pages and rows stays open under the workspace policy (2610). Under the AI level `suggest` (2760) and a lock set to
  "suggestions only" it does not: those are set on a place, and mean that place stays as it is.

## Alternatives
- **Moves and trash as suggestions.** A suggestion belongs to a section of text; a tree change needs its own review screen.

## Consequences
- In a reviewed workspace an agent cannot rename or trash a page it made a minute ago. It can say so, and a person does it.
- The policy still does not apply to personal API tokens, which act as the person (0975).

## References
- apps/server/src/autoAccept.ts, apps/server/src/agentReach.db.test.ts
- 1544, 2610
