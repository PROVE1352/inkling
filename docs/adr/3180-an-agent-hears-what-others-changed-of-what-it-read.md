# 3180. An agent hears at the end of an answer what others changed of what it read

- Status: Accepted (extends [3161](3161-a-source-counts-from-when-it-was-read.md); takes back its limit "the same connection is the person and the name of the app")
- Date: 2026-12-31

## Context
An agent reads page A and works on page B for ten minutes. If somebody changes A meanwhile, `baseVersion` does not notice (it guards what is written over), and the agent notices only when it names A
in `from`. `changes_since` knows, but an agent has to think of asking. In two weeks on one server it happened 20 times that an agent wrote in a page within the hour after somebody else had.

## Decision
- **A ring of the newest 1,024 changes for each workspace** (`changeRing.ts`), in memory. A cell says where (page, sections or properties), who (person, connection, worker) and when, never what was written. It is filled at one
  place, after the change log has committed its lines (`changeLog.ts`). Two writes have no line there and add a cell themselves: a synced sheet, and the properties of a document.
- **Each worker of a connection has a place in it.** With each answer of an MCP tool the cells after that place are looked at, and only those that touch something the connection was given (`basisMarks.ts`). Usually there are none: then the
  database is asked nothing, and the answer is what it was.
- **A cell is a hint to look, the database decides.** What the connection was given is compared with what stands there. Its own edits, what the answer itself just gave, and a value that was put back
  are no change. For the cells of a row its history is taken back line by line until it is what the connection had: only then old and new values are named, and the old one is something it has read.
- **The rights are those of that moment.** The token is looked up again (a call may have waited 25 seconds), and the pages are asked for with the same condition as sources (`mayOpen`). A page in the trash, private,
  limited to a role, hidden from AI or out of range is not mentioned, nor counted, nor that something was left out. A change made while the page was somebody's private one stays unsaid after it was shared again. People are named as far as the
  connection may name them. A person cell says only that it changed.
- **A block of its own, after the answer**, so JSON stays JSON: at most three places, the newest first, then how many more, in about 200 tokens. Text of members stands in `<untrusted_content>`. A section flagged as an injection says
  only that it changed: handing it over unasked would put the connection on suggestions only.
- **To be told is not to have read.** Each change is told once to each worker, and what was told stays unread, also when all of it was shown (a section up to 160 characters): `from` warns of it and a task is held for it until it is read
  again. A client may send a write beside the call whose answer tells of the change, so the server cannot know what the write was written from. What a worker was told last, or wrote last itself, is kept beside what was read, only to
  know what is news to it: not what it knows already, but a value that is put back is ("Amount is 3 again"). When a place stands otherwise than the worker was told, or left it, a source counts as changed and a task is held, also when it is
  again as it was read: what the worker writes may rest on what it heard. Past 200 places in one page the oldest count as changed until they are read again.
- **Old values only of what was shown.** A list with some of the properties notes which ones, and a cell that was cut is none of them: of the others the notice has the name alone. The same for a table that came cut, and for a row the
  connection could not see when it read the table. Such a read brings an earlier one in full up to date for nobody.
- **"I have this version" is a read in full only of what was given in full.** An answer that was cut prints the version of the whole, so `known` and `knownSections` count when this very version was given to the connection uncut, or is its own
  edit. Else they count like a cut text.
- **What is not known is said**, once to each worker. After a restart, or when a ring, the marks of a page it read or the connection itself went out of the memory, the next answer says that not every change may be known (for marks at most
  every ten minutes: the oldest go one by one). The same when the ring went round, but only if a cell was overwritten that touched something this connection
  read and may open now: otherwise the line would tell it how busy the rest of the workspace is.
- A call without a worker's name hears nothing of the connection's own workers, and they nothing of calls without a name: it may be the same one.

## Alternatives considered
- **Compare everything a connection read, at each answer**: exact without a ring, for a query of up to 20,000 pages at each call.
- **A list for each connection, filled at the write**: the same news, but every write pays for every connection, and lists of connections that never come back have to be bounded one by one.
- **Locks on what was read**: agents that hold what they read wait for each other for good.
- **A new tool or a longer description**: the list of tools is at its limit, and an agent would have to think of it, as with `changes_since`.
- **Cells for a page in the trash or moved**: nobody would hear of them, and trashing a folder of 1,000 pages would empty the ring.

## Consequences
- A look with nothing new takes 3 µs, noting a change 2 µs, 1,024 new cells 1.7 ms (`changeRing.test.ts`, a desktop PC). With news it is a token lookup and some short queries, only in that answer: with a section and a row to tell of, nine statements and some 15 ms
  more than the 11 ms of the shortest answer (`changedSince.db.test.ts`, a laptop).
- The rings take 16 MB at most, about 300 KB each when full, and what is kept of connections 16 MB more. A workspace nobody reads with an agent has none.
- Two connections of one person with the same app name are told apart now, also for text: an edit carries its connection until it is indexed. It is not in the log.
- Text a person types is known when it is indexed, 8 to 30 seconds later.
- A connection that was in use within a day before a restart is told once that something may be missing, also when it had read nothing: the server does not know any more.
- Reads over REST (`inklingctl`) are not remembered, so nothing is told there.

## Limits
- New rows of a table, titles, places, comments and links between rows are no news here. `changes_since` has them.
- A change that is stored between the first read of a workspace after a day and the note of that read, some milliseconds, has no cell. The comparison of 3161 still finds it.
- A row changed more than fifty times since it was read is told without values.
- Of one answer the twenty rows changed last that may differ are compared with their history, in one query for all of them. Those beyond are only counted, so the number can include one that holds nothing but the worker's own edits.
- A notice that cannot be made is not lost: its changes come with the next answer of the worker, or past 200 of them the line that not every change may be known.
- When a change is told and the agent writes it over with the right value, `from` still warns until the source is read again.
