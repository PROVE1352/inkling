# 3014. Moving or copying never opens a page

- Status: Accepted
- Date: 2026-12-25

## Context
A page under a limited folder has no limit of its own. Dragged out, it would be open to everyone, and nobody would have decided
that. AI connections move pages too.

## Decision
- A page that leaves a limit takes it along: the limits it had from above and will not have at the new place stay on it as
  *kept* limits. The share dialog shows them ("brought along from where it was before"), and someone who may set limits can remove them there.
- Under a limited page it comes under that limit as well. The sidebar and the move dialog ask first, naming the roles.
- A copy keeps the limits of its original in the same way. So does a mind map made from a page.
- What a person does not see stops them from doing something to the whole: moving, copying, splitting or deleting a page with hidden pages under it
  answers 403 `PARTIAL_TREE`, without a number or a name. An owner or admin can do it. A property of a database is not converted or
  deleted by someone who does not see all of its rows (`PARTIAL_ROWS`).
- An invitation from before the move does not pass a kept limit. The person did not see the page at the old place either.
- Whoever would no longer see the page themselves cannot move or copy it there.
- An AI connection or a token cannot move a page into a limit or out of one: 403 `AUDIENCE_CHANGES`, with the advice to ask a person. Nor can it take a limited page to Private or back. Moving within the same
  limits is fine. Who sees a page is for people to decide, and closing a page to those who read it now is such a decision too.
- An automation does not write the title of a limited row into a database that other people see.

## Alternatives
- *Asking at each move whether to keep the limit.* The dangerous answer would be one click away, and a tool cannot ask.
- *Refusing to move out of a limit.* Tidying up would need an admin.

## Consequences
- A page moved around can collect several limits. Equal ones are kept once.
