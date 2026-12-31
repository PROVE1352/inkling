# 2952. A files cell names files and opens none

- Status: Accepted
- Date: 2026-12-27
- Amends: 2143 (a files field: designed, not in 0.17)

## Context
A database had no place for a photo or a file: people put them in the row's page and could not see them in the table. 2143 had a
design and waited for answers on permissions, exports and forms. What must not happen: a file that is only in a cell is cleaned
away, an undo brings back a dead address, or a cell becomes a way to a file its reader may not have.

## Decision
- **Property type `files`** ("Files & photos"), value `[{ url: '/files/<id>', mime, name }]`, at most 20, in the row's `props`.
  No migration. Only files uploaded to this server; no other address.
- **A cell opens nothing.** `GET /files/:id` asks about the page the file belongs to, as before (2800). The app uploads a cell's file to the
  **row's page**, so whoever sees the row sees its files and nobody else does, guests with that row included.
- **What may be put in** (`filesField.ts`): a file that is already in one of the row's cells, or one of this workspace that the writer
  can see now. A hidden, foreign, trashed or missing file is one answer, 400 `FILE_NOT_FOUND`: its name would be told to everyone
  who sees the row. A file that is there already stays when somebody who cannot see it changes the cell. `name` and `mime` are
  the server's, whatever was sent. The rule is the same for one cell and for `rows/batch`, which the web undoes with.
- **`url` is the whole address on purpose.** The search for uses before a page is deleted for good (2606) already counts a property value
  that is `/files/<id>`, in the values kept from another type (2731) and in templates too. A server from before this type does as well, so
  going back a version loses no file.
- **Nothing is cleaned up while the row lives.** Files go only with their page. A file taken out of a cell stays with the row, so
  undo works however late it comes, and the file counts toward storage until the row is deleted for good.
- **Copies** of a row or a database name the same files, as copied bodies do. When the original is deleted for good, a file moves to a page
  whose cell has it, never to one with more readers (2606).
- **Guests** see files and change none (403 `GUEST_FILES`), like people cells. Read-only and locked databases show them, large on a press.
- **An app from before this type** shows such a cell as text ("[object Object]") and its text field would send that text back: refused (400),
  the files stay. Text pasted over the cell is left out of the batch. Emptying the cell on purpose empties it.

| | |
|---|---|
| New row, import, batch insert, row template, form, automation, button | no files; the row comes first |
| Paste of copied cells | a files cell copies as names; pasted text neither makes nor removes files |
| Paste of a photo, a dropped file | into the one chosen cell, uploaded to its row |
| Filter | empty, not empty |
| Sort | first file's name |
| Group, chart, formula, sum in a rollup | no; a rollup counts rows |
| CSV, Excel, Markdown, public pages, `query` blocks | names |
| Workspace zip | the files, linked from the table (`[a.png](assets/<id>.png)`); one the exporter cannot open is a name |
| Structure template | keeps files of the same workspace; a template file has none |
| files → text, any other type | names, or empty; the files come back with the type |
| any type → files | empty; the old value is kept beside the cell (2731) |
| MCP | `query_rows` prints `a.png (/files/<id>)`, `update_row` takes ids of files uploaded to the row |
| Gallery | "First photo of <property>" next to page cover and first image |

## Alternatives considered
- **Only ids in the cell, names looked up at each read**: a name can never be stale (files are not renamed), and every reader of `props`, the
  SQL ones included, would need the join or show nothing.
- **Only files whose page is the row (2143)**: undo in a copied row would lose the file it had.
- **A cell opens its files**: the server vouches for what it checked, but `props` has older writers and values of removed properties, and
  each download would search the rows of the workspace.
- **Copy the file for each copied row**: 2606 decided against it for bodies; two rules for one file would be worse.

## Consequences
- As in bodies, a copy's photos answer 404 while the original row is in the trash, and open again when it is restored or deleted for good.
- Somebody can put a file of a page with fewer readers on a row: those who see the row then see its name and a blank picture.
- Two people who change one files cell within seconds: the later list wins, as in every cell. The other's file is still with the row.
- Thumbnails are the files themselves, loaded when they come into view; there are no smaller copies.
- A public page of a database shows names, no pictures: its link serves files of that page only (1302).

## References
- packages/shared/src/filesField.ts, apps/server/src/filesField.ts, apps/server/src/fileUses.ts
- apps/web/src/components/collection/cells/FilesCell.tsx, useFilesCell.ts, apps/web/src/lib/filesCell.ts
- ADR 1302, 2146, 2606, 2730, 2731, 2831
