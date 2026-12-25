# 2853. Vault sync removes a note only when its page is in the trash

- Status: Accepted
- Date: 2026-12-25

## Context
The CLI took every tracked page missing from the change feed for deleted. SiYuan lost local files the same
way when its storage was changed (siyuan-note/siyuan#21140). `vaultSyncGaps.db.test.ts` on the old code:
- a token with a smaller range, or a page made private by someone else: the note went to `.inkling/trash`,
  and an edited one was made again as a second page;
- a copy of the server (a restored backup) has the same workspace id: its pages were compared with the
  vault without a question;
- a note edited while a run was going (minutes in a large vault) was written over by the server version
  or moved to the trash with the edit in it;
- a second note of the same name trashed on the same day replaced the first in `.inkling/trash`;
- on macOS a new page `Todo` was written over the unsynced note `todo.md`;
- a directory that could not be read counted as empty, and its pages went to the trash.

## Decision
- Only `trashed` in the change feed takes a note along (remembered in `sync-state.json` if the note cannot
  follow yet). The feed lists the trash from ten minutes before the cursor.
- A page that is missing otherwise is out of sight: its note stays as it is and where it is, is not sent
  anywhere, and is named after the run. Nothing is created in its directory. When the page is back it is
  fetched and merged. A note whose `inkling-id` line was removed is synced as a new page.
- A page whose parent is out of sight keeps the directory its note has.
- Another server address stops the run before it changes anything. `--server-moved` confirms once that it
  is the same Inkling at a new address; every page is then compared.
- Every write over a note first checks that the file is still what the run read. Otherwise it is left alone
  and the next run merges.
- `.inkling/trash` never replaces a file. Paths are compared without letter case and Unicode form. A
  directory that cannot be read stops the run.

## Alternatives considered
- **The server names pages that are out of sight**: it would tell that a hidden page exists; "missing" must
  look the same as "hidden".
- **Ask before removing more than N notes**: runs are unattended, and few lost notes are lost too.
- **Follow a new address silently**: a backup and a moved server look the same from outside.

## Consequences
- A page trashed and deleted for good between two runs leaves its note in the vault, named in every run
  until it is deleted or its `inkling-id` line is removed.
- After `--server-moved` to an older copy, unedited notes take the copy's older text.

## References
- apps/cli/src/commands/sync.ts (`syncAll`, `writeNote`, `trashNote`, `computeServerPaths`, `ensureDir`)
- apps/cli/src/sync/vault.ts (`PathSet`, `scanVault`)
