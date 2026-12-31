# 3161. A source counts from when it was read, not from when something was written from it

- Status: Accepted (extends [3160](3160-a-write-may-name-the-pages-it-rests-on.md))
- Date: 2026-12-27, the way it is found out: 2026-12-31

## Context
An agent reads a report, works for a minute and writes a row. If somebody corrects the report in that minute, the page the server sees at the write already holds the
correction. Kept as it is then, the source would be "unchanged" for ever, for a value that was never compared with it.

The first version kept the time of each read and asked the change log for lines since. No line was taken for no change, and that was wrong in six ways, all of which happened in tests:
a value put back to what it was before the read (the log then deletes its line: nothing is left to report), a synced sheet and a new type of a property (no line at all), the date
or tick of a document (none either), a page changed while it was private (a line its readers may not be told of), and more than 200 newer lines on the page. The log says who
changed what and when. It was never meant to prove that nothing happened.

## Decision
- The server remembers **what** each connection was given, as hashes (`basisMarks.ts`): the version of each section, the properties of a document, the cells of a row. In memory,
  for a day, 20,000 pages and 32 MB at most, 8 MB for one page: past that who read it longest ago counts as having read something else. When the connection names the page in `from`, that is compared with what stands there. Different means changed, whatever
  the log has. The log only adds when and in which section, where it knows.
- What is kept is what the answer held. A section and a row carry their version in the answer; when the server has another one by then, the place is not certain. A whole page
  has none, so it is looked at before and after it is read, and only what was the same both times is certain. The answer and the look are of the same thing: the open
  document when there is one, else the stored one. (`read_page` gave the stored text of a page somebody was typing in, and the typed text was noted.) An export for people
  stays with the stored one.
- **"Unchanged" is said only when it is certain.** What is not certain counts as changed until it is read again: the writer is told in the answer (`Changed since you read it: …`), and
  the source is kept as changed from the start. Nothing is refused.
- Each tool says whose text its answer held. An outline, a list of versions, a count or a sum gives no text and leaves the earlier read as it is. So does a text that was cut, a result of
  `find_context` (it may be a piece of the section), or a row without all of its columns: it counts only for what was never given in full.
  Of such a row the properties are kept that were shown, and a later list with at least those brings it up to date. A version the caller says it has (`known`, `knownSections`) is a read in full only when that version was given in full.
- Its own edits are no change for a connection. For text the index pass knows whose each edit is, and the edit moves the mark on, but only from the very text the connection was
  given. For cells the connection's own lines in the row history since the read are taken back one by one: when that ends at what it read, nobody else had a hand in it.
- Not counted: a section it was not given, comments, places, titles, links between rows. For a source that is one section, neither the other sections nor the headings above it.
- The cells of a row are given by a list of rows or its whole table, not by reading its page, which does not show them.

## Alternatives considered
- **A line in the log for each of the six cases**: this was the second time that the log was found to miss a change. The next writer that leaves no line would be the seventh.
- **The time of the last change of a page and its text, when no line explains it**: smaller, but these times move with a new title or place, and an edit of the agent itself after a
  change that was put back explains the time and hides the change.
- **The agent passes the version it read**: exact, and twelve more characters per source that agents have to carry along and get wrong.
- **Hashes in the database**: they would outlive a restart, for a write at every read.
- **Refuse the write**: the value can be right all the same, and `baseVersion` already guards what is written over.

## Consequences
- After a restart, for a page that was read more than a day or many pages ago, or for one the connection never read itself, the moment of the write counts. The same is true of reads over REST (`inklingctl`): they are not remembered.
- After "changed since you read it", another `find_context` does not settle it, nor does the notice at the end of an answer
  ([3180](3180-an-agent-hears-what-others-changed-of-what-it-read.md)), whatever it shows: read the page or the section. A section that is gone is settled by an answer that says so (`removed:` with
  `knownSections`) or by a read of the whole page, which the line names (`read_page full=true`).
- The text of a state is made once and kept, so a page that is typed in between two reads is made anew for each: about 1.1 s for `full=true` of 300 sections, as the
  first read of any text that long, and 70 ms when nothing changed. Its outline and its sections do not pay that.
- When the look before a read fails, the read goes on and counts for nothing: the page is changed until it is read again.
- "Changed" may stand without a time or a section: the log has no line, or none for this reader.
- A read of a page or a list costs one or two short queries more: some 5 ms for a list of 200 rows on a laptop, where the list took 60. A write without `from` costs nothing more.
- Subagents share a connection. What one of them read again counts as read for the others, unless they name themselves (`as`), and then only for their own changes.

## Limits
- (Until [3180](3180-an-agent-hears-what-others-changed-of-what-it-read.md): "the same connection" was the person and the name of the app for text.)
- Of a whole page the text with its headings counts: another name of one heading makes the page changed.
- Of a database read as a whole table the rows are kept up to 5,000. Rows of a larger one count as changed until `query_rows` lists them.
  The hashes of 5,000 rows take 76 to 129 ms, twice for each read of the table.
- Fifty lines of the row history are taken back at most: a row that the connection itself edited more often than that since it read it counts as changed.
- A section that was never read, on a page where a section that was read is gone, counts as changed when no text on the page is what was read.
- A choice that gets another name in the milliseconds between the answer and the mark is taken for read.
- While a page's index is behind its text (a pass that failed, until it is tried again after about three minutes), the state of the index counts.
