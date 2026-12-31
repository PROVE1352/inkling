# 3061. A document that is still loading is not the page

- Status: Accepted
- Date: 2026-12-25

## Context
Agents that wrote into one page at the same time now and then got `SECTION_NOT_FOUND … (none: the page has no headings)` for a
page full of headings: once in 146 reads. Hocuspocus puts a document into its list first and reads the stored state into it
afterwards. For those milliseconds, longer when the database is slow, and after a load that failed until the document is taken out
again, the listed document is empty, and `liveDoc()` handed it out as "the page as it is open now". A page is loaded anew whenever
someone opens it or an agent writes to it while nobody has it open, so with several agents on the same pages the moment comes up often.

Writes themselves wait for the load, so nothing wrote the empty document over the page. What was decided from it did harm
(each reproduced on the old code by `docLoading.db.test.ts`):
- **A folder in sync could empty a page.** The 412 for a note changed on both sides carried an empty page. The client merged "everything
  deleted" into the note and, on the next run, uploaded that.
- **The version kept before a replace or a restore was empty**, so what was replaced could not be brought back from it. Mention
  chips in the new text became plain text, because the page seemed to have none.
- **A section claimed by another agent could be written**: the claim check did not find the section and left it to the write.
- `read_page` (outline, section), `read_pages` and the workspace's instructions for agents answered with an empty page, `patch_sections` with
  conflicts, a suggestion with "not found". A browser's device copy was told that the server had lost its text.

Whole reads, exports, copies of pages, public pages and the index read `page_docs` or check that a document was loaded; they were right.

## Decision
- `liveDoc()` and `liveDocState()` answer null while Hocuspocus says `isLoading`. The callers then read `page_docs`.
- That is the newest text: a load starts only after the document before it was stored and taken out, and nobody can write to a
  document before it is loaded.
- When `page_docs` cannot be read either, the read is an error. A write that keeps a version first does not happen without it.
- There is one `liveDoc()`. The vault sync had its own, and the offline check asked the list. `openDocuments.test.ts` fails when code
  asks the list of documents in a new place.

## Alternatives considered
- **Wait for the load**: a read would open or wait for documents it does not need, and a failed load would have to be told apart.
- **Look again when a page has no sections**: hides one symptom, and an empty page is a valid answer.
- **Check in the list itself** (a patch of Hocuspocus that lists a document when it is loaded): its own code and ours find a
  document that is loading there, to wait for it or to take it out.

## Consequences
- Versions that were stored empty stay so. `octet_length(state_vector) = 1` on a page with older versions finds them.
