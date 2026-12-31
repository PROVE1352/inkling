# 3156. The tag of the page list is made of the list

- Status: Accepted (amends [0752](0752-http-caching-policy-and-conditional-gets.md) for the list of pages)
- Date: 2026-12-27

## Context
The ETag of `GET /workspaces/:id/pages` was made of a marker of the workspace: the latest edit of any page in it and how many there are. It
was cheap, a 304 without reading the list. But it moved also when somebody wrote in a private page or in one that only some roles see. Whoever
asked again and again saw a new tag on the same list, and so knew when a colleague was at work on something hidden from them.

## Decision
The ETag is a hash of the answer: what this person's list says, and nothing else. The list is read before the tag is known.

## Alternatives considered
- **The marker counted over the pages the person sees**: about as much work as reading the list, and one more thing to keep in step with it.
- **No tag**: older tabs and scripts that ask often would get the whole list each time.

## Consequences
- An answer "nothing changed" costs as much on the server as the list itself (numbers in docs/PERFORMANCE.md). A tab that is told of changes asks for it
  every 3 minutes at most when there are none; guests and tabs from before 0.36.2 ask every 20 s.
- Changes the old marker did not count (the level of a page for AI connections) are seen at once.
- What is remembered for `?since=` ([3155](3155-the-list-of-pages-comes-as-what-changed.md)) is kept apart for AI connections as such, not by whether anything is
  hidden from AI anywhere: the first page hidden by a colleague would otherwise show as one whole answer.
- The tags of the graph, link islands, due list and databases are still made of the marker (KNOWN-ISSUES, Security).

## References
- apps/server/src/routes/pages.ts, versions.ts; pageListDelta.db.test.ts, liveChanges.db.test.ts
