# 2945. Every settings screen is a list and its parts

- Status: Accepted (replaces the tab groups of [2692](2692-import-and-export-in-the-settings-parts-found-by-name.md))
- Date: 2026-12-25
- Changed by: [2947](2947-settings-are-a-window-over-the-page.md) (a window on a wide screen, rows without boxes, a search)

## Context
Personal settings were a list with one open section. Workspace settings were tabs in a row, cut off at the edge of a
phone, and the admin screen was one page with seven sections under each other, every user with up to eight small buttons. An amber card for "no copy outside this server" looked the same as a failed backup.

## Decision
- One frame, `components/SettingsFrame.tsx`, for the person, the workspace and the server: names at the left, the open
  part at the right; on a phone the list is its own screen. Addresses do not change: `#section` for the person, `?tab=`
  for the workspace, and the admin screen gets `#status`, `#users`, `#backups` and so on. `/admin` alone still opens.
- A list comes before the form that adds to it. Inviting, a new signup key, a new webhook and a manual ban are behind one
  button and open a dialog.
- What may be done to one row (a member, a user, a group of workspaces) is one button at its end, `components/RowMenu.tsx`.
  It shows the present value where there is one (the role of a member). A new action needs no new room in the row.
- The admin status says first what `isUrgent` ([2941](2941-the-status-line-is-for-what-cannot-wait.md)) says cannot wait.
  Other warnings are "Worth setting up", without a warning colour. On a phone the urgent lines stand over the list.
- Confirmation texts of what cannot be undone keep their words. Revoking a signup key now asks as well.

## Alternatives
- *Tabs that scroll sideways on a phone*: what is outside the screen is not found.
- *Changing the levels on the server*: the notifications and older clients read them.

## Consequences
- Actions on members and users are one press further away; the row is readable at 390 px and in long English.
- Whoever relied on finding text on the whole admin page with the browser has to open the part first.
