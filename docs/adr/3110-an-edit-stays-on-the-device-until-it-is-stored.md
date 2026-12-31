# 3110. An edit stays on the device until the server has stored it

- Status: Accepted
- Date: 2026-12-27
- Amends: 2200, 2201, 3045 (an acknowledgement cleared the copy's unsent mark), 1921 (what a killed server loses)

## Context
The server acknowledges an edit when it is in memory and writes the document 2 to 10 seconds later. The browser took the acknowledgement for the
end of it. A server killed in between (out of memory, `docker kill`, a power cut) lost those seconds, unless the tab was still open and sent its
document again. With offline copies on, the text was on the device, but without a mark: the check found edits the server did not
have and nobody had left unsent, took that for a restored backup, and put them into a recovery item.

## Decision
- **Two marks.** An acknowledged edit is `sent`; it stays `pending` on the device until the server says it is in its database.
- **The question goes over the page's own connection** (`lib/offline/stored.ts`): `{t:'stored?', n}` after the acknowledgement, answered with
  `{t:'stored', n, stored}` once a store that covers it is committed. The process that answers there is the one that took the edit. At most one
  question per page is on its way, so a page being typed on asks once per store and not once per letter.
- **The answer is checked.** It counts only if the database has everything the document held when the question went out. An edit that rests on
  words the server never got (another tab of the browser had them first) is acknowledged and put aside there without a change to the document,
  so the server's "stored" says nothing about it. The mark stays and the question is asked again after 1, 3, 10 and 30 s.
- **`stored`** is the state vector of the database. The connection starts with it (`{t:'gen', gen, stored}`), and the copy keeps the last one. The
  sync gate compares the server with that instead of with everything the device holds. What a crash lost goes back up by itself, also what
  others had typed and this tab had seen. A database restored from a backup lacks part of what it had said was stored, and is still found out.
  For that a page that is only read, in an app with offline copies on, asks too: every 15 s while others change it.
- **Nothing is asked about text the server has.** Somebody who closes the tab a second after the last letter leaves a mark behind. If the
  page was restored, locked or put in the trash since, and the database has every letter of theirs, the copy is dropped without a recovery item.
- A page that is left asks for its store at once (`now`, at most once a second per page) and keeps its connection for the answer, 3 s at most,
  without its presence. The editor shows nothing new: "not uploaded yet" is still about the acknowledgement.
- Bringing back a recovery item waits for the store too, before the item is deleted.

## Consequences
- A server of before never says `stored`; there an acknowledgement clears the mark, as it did. An app of before ignores the new messages.
- If the edit was only a deletion and the page was restored since, the deletion is dropped. No text is lost by that.
- After a restored backup, what others wrote in the last quarter of a minute or so before a copy was closed can go back up from it unseen: the copy had not
  heard yet that this was stored. Everything older is found out, as before.
- The canvas and page embeds keep no copy, so a crash still takes their last seconds unless the tab stays open.

## Alternatives considered
- **Storing at every update**: a write of the whole document per letter.
- **A log of updates on the server's disk**: covers a killed process, but it is a second place to restore, back up and delete text from.
- **Asking over HTTP**: the answer may come from a server started since, which has never seen the edit and says that all is stored.

## References
- apps/server/src/collab.ts (`askStored`), routes/offlineSync.ts; apps/web/src/lib/offline/stored.ts, pageCopy.ts, decide.ts
- apps/server/src/crashKeeps.db.test.ts (a real server, killed), apps/web/src/lib/offline/unsent.test.ts
