# 3190. A file is in its place before its row is made

- Status: Accepted
- Date: 2026-12-31
- Amends 0751 (uploads were renamed after the row)

## Context
An upload was written beside its final place, its row was committed, and only then the file was renamed to the id of the row. A server that was
killed in between, or a rename that failed, left a row without a file: a picture that is on the page and cannot be opened, with nobody told.
The Markdown import did the same with its attachments, and wrote them in place, so a kill could also leave half of one. The Notion import had the
right order, but on an error it took the files away also when it could not take their rows away, and so did the clean-up of the other import.

A file without a row costs some disk. A row without a file is lost work. So everything that can break has to end on the first side.

## Decision
- **One way in** (`storedFiles.ts`): `keepFile` takes a finished file in `uploads/.upload-*`, picks the id, puts the file at that id, and only then
  makes the row. `storeFile` is the same for bytes that still have to be written or moved. The upload route (people and connections), the
  Markdown import and the Notion import use it, and nothing else inserts into `files` (`quota/sweep.test.ts` counts the calls as insert sites).
- **On an error both are gone**: the file goes when there is certainly no row. That is so as long as no COMMIT was sent (ADR 2932).
- **A COMMIT without an answer** may have been done. A SELECT cannot tell: it does not see a transaction that is still ending. So the same id is
  inserted once more and taken back. That insert waits for the other transaction, and then either finds the row or not.
  - The row is there: the upload is done, and the person gets the usual answer.
  - It is not: the file goes, and the request fails.
  - The database does not answer three times in about two seconds: the request fails and **the file stays**, with one line in the log.
- **Files of an import that fails go with their rows** (`dropFiles`), and stay when the rows could not be deleted. The Markdown import now
  does this for every error before its pages are made, not only for the one of the pages themselves.
- **On the disk first** (fsync): the file before it is renamed and the folder after it, both before the row. Postgres does the same with its row, so
  without this a power cut could keep the row and lose the bytes. A filesystem that cannot do it works as before; a full or broken disk is an error.
- **Files without a row are counted, not deleted**: Admin › Status says next to the uploads how many files on the disk belong to no row, once they are an
  hour old. Nothing removes them by itself. After a backup was restored, or with a wrong `DATABASE_URL`, such a file may be the only copy.
  What was still arriving (`.upload-*`) is removed at every start, as before.

## Alternatives considered
- **A state on the row** (`arriving`, then `there`): a migration, and every reader has to know it.
- **The row and the rename in one transaction, rename last**: the COMMIT can still fail after the rename, and then the same question is open.
- **Deleting files without a row at night**: see above. The disk is cheaper than a mistake.
- **Copying when `DATA_DIR/tmp` and `DATA_DIR/uploads` are on different drives** (EXDEV): the folder import has never worked there. It still
  fails, but leaves nothing.

## Trade-offs
- Two fsyncs for each file, and for an attachment of an import a transaction instead of one statement: 200 KB took 15 ms instead of 2 ms on Linux
  in a virtual machine on a laptop (p95 27 ms). An import of 1,000 pictures takes some 14 s longer there.
- A file whose request failed because the database was away may stay on the disk with its row, or without it.

## Consequences
- No migration. Rows without a file from before stay as they are.
- Tests: `storedFiles.db.test.ts` kills a process at each step, lets the rename fail (EIO, ENOSPC, EXDEV), and reaches the database through a proxy
  that loses the COMMIT, loses its answer, holds it back, or lets nobody through afterwards.
