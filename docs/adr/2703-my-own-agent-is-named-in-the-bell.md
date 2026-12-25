# 2703. My own agent is named in the bell

- Status: Accepted
- Date: 2026-12-25
- Amends: 1534 (approval requests from suggestions)

## Context
When the page owner's own agent suggests a change, the event has no actor, because the engine never notifies people of what they did
themselves. The bell then said "Someone asked for your approval", as if a stranger had been there.

## Decision
- `GET /notifications` adds `ownAgent: true` to an approval request without an actor whose connection name is on a suggestion of the caller.
  The bell says "Your agent (Claude Code) suggested a change for you to approve". The event itself stays without an actor.
- No actor also means that the person's account was deleted. An agent connection is then not named (`via` is null) unless it is the
  caller's own. The markers of a public form and of an automation are no one's connection and stay.
- The answer to one's own suggestion no longer says "Someone" either.

## Alternatives considered
- **Writing the owner as the actor**: the engine leaves the actor out of the recipients, for good reasons everywhere else.
- **Taking every item without an actor for one's own**: would call the agent of someone who left "your agent".
