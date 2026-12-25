# 2793. The restore test asks for disk space first

- Status: Accepted (amends [0606](0606-backup-verification-and-restore-test.md))
- Date: 2026-12-25

## Context
The weekly restore test copies the database next to the real one. On a tight disk the copy could fill the volume the app
writes to.

## Decision
- Before the copy is created the script needs: the database's size, the write-ahead log of loading it (its size, at most
  `max_wal_size`), and `BACKUP_MIN_FREE_MB`.
- The free space is asked of the database server (`COPY … FROM PROGRAM 'df …'`, a fixed command), because the sidecar does
  not see that volume. It needs a superuser, which the role of `compose.yaml` is. Where that is refused, the backup volume
  is measured instead and the message says so.
- Too little: nothing is created, the script ends with 3, and `restoreTestSkipped` in `status.json` holds the reason. Admin
  › Backups shows it and the server status turns amber. It is not a failure and sends no alert. `lastRestoreTest` stays, so
  the next backup tries again.

## Alternatives
- **Record a failed test**: a red banner and mail about a backup that is fine.
- **Mount the database volume into the sidecar**: every installation's compose file would have to change.

## Consequences
- With the backup volume as stand-in the check can be wrong in both directions when the disks differ.

## References
- deploy/backup/restore-test.sh, deploy/backup/lib.sh (`db_free_bytes`), apps/server/src/backup/restoreTestSpace.test.ts
