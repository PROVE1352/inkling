# 3216. What to do next: the first steps, what is to be fixed, a new version

- Status: Accepted
- Date: 2026-12-31

## Decision
- **First steps.** A new server opens a window for its first administrator: invite people, look at the backups, connect an AI. It opens by itself while three things hold: nobody has closed it (`setup.done`), there is one account (trial accounts do not count), and `ONBOARDING` is on.
  The migration writes `setup.done` where people were already, so no running server gets it with an update. It comes after the introduction for a new account and never over an open dialog or somebody writing. Closing it is for good; "General" opens it again.
  The link for the team is an ordinary signup key, made when the button is pressed and not when the window opens.
- **What is to be fixed** in the server status says how: a sentence, and the command to copy or a button to the place on the screen. The list stands first, with its number at the row of the status. A table in the web client (`status/fixes.tsx`) has the way out of each finding of
  `status/evaluate.ts`, and a test fails for one that has none. What was only never set up has the same, further down and without a colour.
- **A new version** is shown with the points of its release notes, whether it fixes a security problem, and the command for a server made with the one-line install. The app does not update itself: it runs inside the container that is replaced, and giving it the Docker socket
  gives it the machine. "Check again" asks GitHub at most once a minute.

## Alternatives
- **Running the commands from the screen**: the same socket.
- **The first steps as a page that stays**: the checklist for a new account is one already (2380).
