# 3212. A stored setting that cannot be read closes

- Status: Accepted
- Date: 2026-12-31

## Context
A value in the file that cannot be read stops the start: whoever wrote it is at the terminal and sees why. A stored value was written through a screen, and whoever can repair it needs that screen. It can still be wrong: changed by hand, from another version, damaged.

## Decision
- **The server starts**, and only that setting is replaced. What it is replaced with stands in the registry beside it:
  - sign-up closes: a signup key is needed, the number of people is 1, one an hour, one from an address, the email has to be confirmed;
  - a limit falls to the lowest value the screen can store;
  - blocking after failures has its defaults; uploads by AI are off;
  - of the features turned off, the names that are known stay off; with none known, all of them are off;
  - a time after which something is **deleted** never becomes shorter: no cap on the trash, the longest time for deleted workspaces, all versions. A closed door can be opened again, a deleted page cannot.
- The last value that could be read is not looked up in the record of changes: it may be the one somebody had just closed.
- `app.settings` in the server status is an error with the names, so it stands under what has to be looked at now and in the strip of administrators. The log has the names, never the values. The setting says on the screen what is used instead, and saving any value repairs it.
- A name that is not known belongs to another version and is left alone.

## Consequences
- A damaged storage limit makes the server read-only until it is repaired. That is loud, and it is on the side that loses nothing.
- **Going back to a version before 0.47**: it does not read the table, so what was set only on the screen is open again. **Settings file** on the screen has the lines to copy into `.env` first (3215). Coming forward again they count as before.
- **Restoring a backup** brings back the settings of that day with everything else, also a sign-up that was open then. The change log goes back with them.
