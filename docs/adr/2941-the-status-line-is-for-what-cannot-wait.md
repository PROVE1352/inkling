# 2941. The status line at the foot is for what cannot wait

- Status: Accepted (replaces the banner rules of [1233](1233-admin-status-banner-once-a-day.md))
- Date: 2026-12-25

## Context
The one-line banner raised every amber row, once a day. On a server without a backup service it stood on every screen, in
the strongest colour of the app, for something that had not changed since the server was set up.

## Decision
- The line shows only `isUrgent` items (`status/seen.ts`): every error, a scheduled backup that was missed or never ran,
  a disk or the instance limit running full. Settings that were never made, hints and an ordinary new version are on the
  admin screen alone. The server's levels do not change.
- It stays until it is closed or solved. Closing remembers `item:level:reason` and, for a backup, the time of the failure,
  for that admin in `localStorage`. The next failure is shown at once and the same one again after 24 hours. Numbers in
  the text are not part of it. What is solved is forgotten. (0.30 left the time out and kept it for ever: an admin who
  closed "backup failed" once was never told again on that browser. Changed for 0.31.)
- One line under the page, in the look of `Notice`: the page gets shorter, nothing is covered.

## Alternatives
- *Every warning once a day, as before*: the same news daily until people close it without reading.
- *An "urgent" field from the server*: the levels already say it except for two rows, and an older server would have none.
- *Quiet until it is solved, as in 0.30*: a failed backup is also pushed to administrators
  ([2792](2792-a-failed-backup-is-pushed-to-administrators.md)), but only to devices where notifications are on.

## Consequences
- A backup that fails every night shows every morning until it is repaired. Settings never made still stay out of the
  line, which is what made people close it without reading.
