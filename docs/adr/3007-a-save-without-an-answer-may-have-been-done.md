# 3007. A save without an answer may have been done

- Status: Accepted
- Date: 2026-12-25
- Amends 0815 (the merge after a 412) and 2813 (newer ink on open screens)

## Context
Pen mode saves the page's whole list of strokes and says which version it is based on. When the version is another one, strokes that were in the base and
are not on the server any more count as erased by somebody else, and go from the screen (ADR 0815). The base only moved with an answer. So:

1. Six strokes are cleared. The server does it, and the connection breaks before the answer.
2. The person undoes it. The screen shows six strokes; the base still has them.
3. The next save gets a 412 with an empty list. All six were in the base, so "somebody else erased them": the screen is empty, and so is the page.

The same with a few strokes under the eraser. The other way round, a stroke that was drawn, saved without an answer and undone came back.

## Decision
- **A save that got no answer leaves its difference to the base behind as `unsure`** (`InkBase.unsure`): what it added and what it erased. No answer means a failed
  request or a 5xx; a 4xx is an answer. Several in a row add up.
- **For an unsure stroke this screen decides** in the merge (`mergeConflict`): shown here, it is kept or added again; not shown, it goes. For all others the rule is as before: **what
  another device erased stays erased.**
- The next answer (a save, a 412, a newer version read) brings a new version and a base without `unsure`: a save on the old version can no longer succeed, also when it arrives late.
- **Erased on two devices and undone on one: the stroke is there again.** The undo is the last thing a person said about it, and it is what happens when all answers arrive.
  The same when the undo came while the save that erased it was on its way and is then refused with a 412. Erased and undone before anything was sent is no change, and the other device's erasure stands.
- What failed to be saved is sent again on `online`, as soon as a newer version was read, and after 3, 6, 12, 30 and then every 60 s (a server that restarts gives no
  `online`), not only with the next stroke. The message that it could not be saved comes once.
- **A fourth 412 in a row** no longer gives up on the old base (every later save then failed as well): each 412 is merged, and after the fourth the next save waits a second.
- **The pen put away or another page opened** before an answer came: strokes, base and `unsure` stay in the tab's memory (with the queries, so signing out clears them) and are taken up when the pen comes
  out on that page again. Until then the layer that was closed goes on trying.
- **Only as the person who drew**: a layer remembers who was signed in. After signing out a late answer keeps nothing, puts nothing back into the cache and sends nothing, whoever signs in next
  in that tab.
- **429** says that the save was not done and that it may be sent later: the same pauses. Other refusals (4xx) are not sent again by themselves.

## Alternatives considered
- **Asking the server which saves it has done** (an id per save): a column and a protocol for something the client can work out.
- **Reading the page after every failed save**: the read fails as well, and in between the person has already gone on.

## Limits
- Nothing of the page body's ink is kept on the device. After a reload or a closed app the page shows what the server has: a clear that was done stays done, and an undo that was not saved yet is lost,
  like every stroke that was not saved yet.
- A stroke that was saved without an answer and then erased on another device comes back once: nothing tells it from one that never arrived.

## Consequences
- The format, the route and the place of the ink are unchanged.
- Tests: `components/ink/inkAnswers.test.ts` runs two real layers against a server that loses requests and answers and delivers some late, `lib/inkSync.test.ts`.
