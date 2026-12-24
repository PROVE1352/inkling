# 2606. Files that other pages use outlive the page they were uploaded to

- Status: Accepted
- Date: 2026-12-24

## Context
`files.page_id` is the page a file was uploaded to. It decides who may download the file (the page's
visibility, docs/adr/1302-* for public links) and when the file goes. Duplicating a page, copying blocks to
another page, `split_page`, templates and row templates copy the `/files/<id>` URL, not the row. Deleting the first page
forever, by hand or by the hourly trash purge, deleted its files without looking for other uses, so the
pictures and attachments of every copy were lost with no way back. Copies made in the past have this problem
too, so giving new copies their own files would not be enough.

## Decision
**Look before deleting** (`fileUses.ts`, `purgePages`, the only way pages leave the trash). A file is used by a
page of the same workspace, live or in the trash, when its address is

- in the body: any attribute or link of the Yjs tree (attachment blocks, links, canvas pictures), read without the
  editor schema so unknown blocks count;
- the whole value of the cover, the icon or a property;
- in a row template of the database, or in a stored version (a restore brings the picture back).

Typed text and captions do not count. A document that names the file and cannot be read does. Page templates count,
but cannot hold a file.

**Move, do not copy.** A used file gets the `page_id` of a page that uses it. The row, its size in the storage
count and the URL stay as they are. When that page is deleted forever later, the same rule runs again.

**Nobody may gain access.** A use is only a URL in a document, and anyone who knows an id can write one. So the
target is chosen by who can open it (`placeFile`), not by who wrote the use:

| Deleted page | The file goes to |
|---|---|
| private | a private page of the same author, else it is deleted |
| shared | a shared page that no guest and no public link reaches beyond those of the deleted page |
| shared, only used in one person's private pages | that person's page (a member, who could see the file) |
| shared, otherwise (a template, private pages of several people, a page with a further guest) | no page: `page_id` null, readable by every member and nobody else |
| shared, and a page on a further public link uses it | a private page that uses it, else it is deleted: a file without a page is served on every public page that names it (docs/adr/1302-*) |

Another workspace never keeps a file: its members are other people. Account deletion looks for nothing: the files
are on private pages of the person, and all private pages of the person go.

**The tree lock is not held while looking.** The search runs before the lock. Inside the lock only what was
written since is read again: page, body, row-template and template rows whose `xmin` is not older than the oldest
transaction running at the first look, plus open documents that are not stored yet. More than 500 such pages or 32 MB
of bodies, or a deleted tree that is no longer the one looked at, starts over without the lock; after three
attempts nothing is deleted (409 `PURGE_BUSY`; the hourly job tries again an hour later). A page without files costs no
search.

**File rows go in the same transaction as the page.** They were deleted after the commit; a failure in between
left rows with `page_id` null, which every member can read, private files included. Blobs are still unlinked
after the commit.

## Alternatives
- **Copy the files when a page is duplicated.** Does nothing for existing copies, pasted blocks or templates, doubles
  storage, and the document has to be rewritten. It would solve the private-to-shared case below.
- **A table of file uses.** Makes the search an index lookup, but needs a migration with a backfill over every document
  and version, and every writer of documents has to keep it right; a missing row deletes a file.
- **Never delete a file that any page names.** Lets anyone who knows an id keep a private file alive, and still
  leaves open which page guards it.
- **Move to any page that uses it.** Would show a private file to whoever wrote its address down, and publish a
  file through a public page, which docs/adr/1302-* closed.

## Consequences
- Cost, measured with `scripts/file-uses-bench.ts` (7.5 KB bodies, four stored versions per page, every fifth page with
  a picture; Postgres 16 in a container with one CPU, median of three). The time grows with pages and versions, hardly
  with files; the lock is held for tens of milliseconds:

  | Pages (bodies) | Files on the deleted page | Search, no lock | Tree lock held |
  |---|---|---|---|
  | 1,000 (7 MB) | 0 / 1 / 50 | 2 / 168 / 178 ms | 6 / 12 / 13 ms |
  | 5,000 (36 MB) | 0 / 1 / 50 | 2 / 1,044 / 1,062 ms | 4 / 18 / 38 ms |
  | 10,000 (73 MB) | 0 / 1 / 50 | 2 / 3,105 / 3,650 ms | 4 / 39 / 29 ms |

- Some uses still lose their file, because the only pages left have a wider audience: a private page copied and the
  copy then moved to the shared section, blocks pasted from a private page into a shared one, a private page saved
  as a template, a copy published on its own. In all of them the wider audience never saw the picture (404 before
  the deletion too); its author did. The log says how many files a purge deleted this way. Closing this needs a file
  that remembers it may not be shown (a new column) or copies with their own files.
- While the original is in the trash, its files answer 404 in the copies too, as before; they open again after a
  restore or when the original is deleted forever.
- A file with `page_id` null is not deleted until the workspace is. It also follows
  the rule for files without a page from then on: a public page that names it later, written by anyone who may edit
  that page, shows it (docs/adr/1302-*).
- A person who can see a file on a shared page can keep it by using it on a page of their own. They could
  download it and upload it again.
- Gallery covers are the first image that belongs to the row: a row that takes over a file can get a cover.
- An edit that reaches the server only after the deletion (an offline device, the instant between the second
  look and the commit) is not seen.
