# 3015. Open pages follow who may see them

- Status: Accepted
- Date: 2026-12-25

## Context
An editor connection is judged when it opens and then stays. 2721 closed or froze connections after a change of a person's
role, by a call in each route that changes one. Moves did nothing, and a connection that was opening during a change kept the
old answer.

## Decision
- Every change of access already bumps the workspace's access version in its transaction (1071). `bumpAcl` now also announces it. When the version
  has committed, each open page is judged for each person who has it open, in one statement, and connections of those
  who no longer see it are closed. The routes for roles and limits do this before they answer.
- A connection remembers the access version it was judged under. If another one is current when it is ready, it is judged again.
- People who lost or gained sight of a page get `{ t: 'access' }` in their inbox channel, and the browser reads the sidebar again. It names the
  workspace and nothing else. What limits hide from each person is compared with the last time (0.37): a page that was there then and is hidden
  now, or was hidden and is not. A page made in a limited folder since, one that came there from somebody's Private section and one deleted for
  good are no news to those who never saw them. A page made since that was open to all before it was limited is: the watch of the lists (3125)
  has seen it open, or a limit younger than the page took it from a place the person sees. Where nobody watches, they are told.
- A page that only some roles saw and that now goes to others, by a limit or by a move, is told by the watch of the lists (0.37.1), with
  `{ t: 'changed', k: ['pages'] }`. It knows where the page stood at the last look and which limits stood on it, and asks who passes those. So it
  also reaches people whose sight was never judged since the server started, and nobody who did not see the page there.

## Consequences
- A page made in the open and moved into an older limited folder within the same second, before the watch looked, sends no `access`. Whoever has
  it open is cut off as ever; a list that was read in that very second shows its title until it is asked for again.
- A page made in a limited folder and moved within the same second, to a place under the same outer limit, sends an `access` to somebody who has
  the role of that folder but not that of the outer one. It names only the workspace.
- New code that changes access has nothing to remember about sockets, only `bumpAcl`, which it needs for caches already.
- What is on a screen at that moment has been read. The editor closes the page; an open list is read again.
- Measured in `pageLimitSockets.db.test.ts`, from the start of the request to the closed connection, four runs on a busy shared Mac: 20 to 152 ms
  for a limit, a role taken or deleted, an invitation taken back and a move into a limited folder.
