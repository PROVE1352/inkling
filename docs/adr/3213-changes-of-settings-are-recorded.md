# 3213. Changes of settings are recorded, and do not overwrite each other

- Status: Accepted
- Date: 2026-12-31

## Decision
- Every row has a number, `rev`, that goes up with each change. A save names the one it was shown; if it is not the present one any more, nothing is saved and the answer names the settings (409 `SETTINGS_CHANGED`). The screen shows the value that is there now, keeps what was
  typed, and a second press saves over what the person has now seen.
- `server_setting_changes` has who changed what from what to what, and is not cleaned up: a server has a few of these a month. It outlives the account of the person. Of a secret it says only that it changed.
- **Taking back** a change is another change, with the same checks and the same question for the password. Only the newest one of a setting can be taken back; an older one would undo what somebody decided later.
- **A shorter time says what it deletes.** For `LIMIT_TRASH_DAYS` and `WORKSPACE_RESTORE_DAYS` the server counts what the next hourly cleanup would take because of the change, also what lies under it. The save sends the numbers the person saw and the server counts again in the
  same transaction; if it is more, nothing is saved (409 `SETTINGS_WOULD_DELETE` with the numbers). The same holds for taking back.
- **So does a lower number of versions.** `LIMIT_VERSIONS_PER_PAGE` deletes no version by itself: each page loses what no longer fits when it is saved next. The number is counted by the rule that then deletes (`pruneSet`), shares of AI steps included, in one statement:
  pages with few versions are passed over on the index, and no stored document is read. 450,000 versions of 20,000 pages: 1 to 4 seconds on a laptop.
- **The database is right.** Memory and database can come apart: another process saved, or a commit went through and its answer was lost. A save reads all rows first, under the lock; if their numbers are not the ones in memory, what is in the database goes into use.
  Otherwise every later save would be refused until the next start.

## Alternatives
- **The last one wins**: two administrators on a day of trouble, one closing sign-up and the other saving the page that was open since the morning.
- **Deleting at once on saving**: the hourly cleanup knows the locks and the files that other pages use. An hour is also time to take it back.
