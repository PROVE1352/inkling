# 2947. Settings are a window over the page

- Status: Accepted (changes the look of [2945](2945-every-settings-screen-is-a-list-and-its-parts.md), keeps its parts and addresses)
- Date: 2026-12-25

## Context
On a wide screen the settings stood in the middle of an empty page: a list, boxes with a few rows each, wide gaps. What
belongs together was hard to see, a row had to be known by its part to be found, and opening them left the page.

## Decision
- From 640 px on, the settings of a person, a workspace and the server are one window over the app (`SettingsWindow.tsx`,
  at most 1,040 px wide, 88 % of the height, at most 960 px). On a phone they stay a list and its parts.
- Addresses do not change. `App.tsx` draws the last place of the workspace behind the window (`lib/settingsWindow.ts`).
  A reload keeps that place for the tab; opened by its address, the home of the workspace stands behind. Closing goes
  back over every step made in the settings, or replaces the address when there is nothing to go back to.
- The page behind stays mounted, so its scroll position, its text and its ink are where they were. This is safe because
  the window takes the keyboard like every dialog ([2946](2946-the-keyboard-belongs-to-the-dialog-that-is-open.md)).
- At the left: whose settings these are, a search, named groups of parts. A part with three or more named groups lists
  them under its name; the one being read is marked by weight and colour.
- The search finds parts and rows (`lib/settingsIndex.ts`) and goes to the row. `settingsIndex.test.ts` fails when a row
  with a fixed name is missing from it.
- At the right: rows without boxes. Two distances only, the one between rows and a thin line between groups. The
  explanation of a row is one grey line under its name; more than about two lines goes behind "?". A group with nothing
  in it is one line. `components/settings.css` does this for lists and forms made for other screens as well.

## Alternatives
- *An empty ground behind the window*: needed only if a key could reach the page. None does.
- *A window without an address*: links to a part, and the browser's back, would stop working.
- *Reading the names of the rows from the open screen for the search*: finds only the part that is open.

## Consequences
- The page behind goes on working: edits by others arrive, and it keeps its connection.
- A new row with a fixed name has to be added to the index. Rows of the admin screen are not in it, only its parts.
