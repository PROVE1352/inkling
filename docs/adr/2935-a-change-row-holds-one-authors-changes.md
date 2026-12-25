# 2935. A row of the change log holds one author's changes

- Status: Accepted
- Date: 2026-12-25

## Context
Whose a change is was decided when it was indexed: the request that was writing to the page at that moment, or else the one person who had typed since the
last pass (ADR 1625). A page had one such request, the latest, and it held the page until its document was closed. With several writers at once the
names got mixed. In a test with a person and one agent, 92 of 180 typed words were logged as the agent's; with a second writer 145 of 180, and 120 of the
360 writes had the other's name. The same name goes to mentions, "last edited by", the activity, section marks, webhooks and the review of AI edits.

Worse, a row then holds two people's changes. **Undoing an agent's change took the words with it that a person had typed while the agent's write was
being stored**, and said that all was well. (The version "Before revert" had them.)

## Decision
The author is noted where the change is made (`context/attribution.ts`).
- Every transaction of an open document has one: the user of the connection it came from, or the actor of the request it was made in. The actor follows
  the request's own calls (`AsyncLocalStorage`), so requests that write at the same time do not see each other's.
- When the side changes, from typing to a write, from a write to typing or from one actor to another, the body as it was is kept. A store hands these
  bodies on with the one it stored, and the index passes go through them in order. So the rows of a write hold that write only, and can be undone alone.
  The body is encoded only when a side changes while there are changes that no store has taken yet.
- People who type at the same time share a body, since keeping one for each keystroke would cost too much. The top-level blocks that each of them changed,
  or that stood before one they took away, are noted, and one pass writes an entry for each: a section that one person changed is theirs, one that two
  changed is nobody's.
- What waits for a store that failed, or for a pass, keeps its authors. At most 8 bodies of a page wait, and 16 MB; more are put together from the oldest,
  and the rule for sections decides there too.
- Mentions go by the block they are in.

A write no longer indexes pending typing first and waits for it, as ADR 1625 had it: the kept body does that.

## Alternatives considered
- **Only naming nobody when a pass has two authors**: no wrong name, but an agent's write at the same time as typing could be neither reviewed nor undone.
- **An author for each character, from the Yjs client ids**: all server writes have one id, deletions have none, and the log compares text.
- **A body for each person who types**: an encode at every other keystroke when two type.

## Trade-offs
- Writes of different agents to one page at the same time each get a pass; before, they shared one. Twenty writes to a page of 1.2 MB without a heading, by two
  agents in turns, were answered after 18 s instead of 6 s. By one agent nothing changes.
- When more bodies wait than the limits allow, a section that a person and an agent both changed is nobody's, and the review of AI edits does not list it.
- The authors of changes that were not logged yet are lost when the process dies; the pass at boot logs them as nobody's, as before.
- Two routes write without naming an actor, as before: ticking a task outside its page, and the vault sync. Their changes are nobody's, and no longer the typist's.

## Consequences
- Tests: `context/authors.db.test.ts` (the undo, a person and two agents in one section, two people, a failed store, mentions and the last editor);
  `context/typingAttribution.db.test.ts`.
