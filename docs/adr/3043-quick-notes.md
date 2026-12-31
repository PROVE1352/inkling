# 3043. Quick notes: a text box that opens from anywhere

- Status: Accepted
- Date: 2026-12-25

## Context
Writing something down took choosing a place, waiting for an editor and giving a title. On a phone that is too long for a thought.

## Decision
- One plain text box over whatever is open. It has the focus as it opens. It saves when it goes away: its button, Esc, ⌘Enter, a press
  beside it, the phone's back (the open box is a step of the history), another page. "Discard" is there for the other case, with undo.
- The text is read from the field when it closes, so a syllable the Korean keyboard is still composing is in it. The Esc that ends a
  composition does not close the box.
- Each note is a page of its own, in **one folder of the private section** of the workspace that is open (else the last one used). Its first
  line is the title; a first line over 80 characters stays in the text as well. The folder's key comes from the workspace (ADR 3040), so
  two devices without a connection mean the same folder. If it is in the trash or somebody moved it to the shared section, a new one is made: notes are private, and
  the box says so. It can be renamed and moved.
- It opens with ⌘J, from the command palette, the menu beside "New page", a button at the lower right on touch screens,
  the installed app's icon (`/quick`, a manifest shortcut), and the share screen has "Save as a quick note".
- The button stands on lists only: the home screen, what is due, later, the activity, folders. A page is for reading and writing; there it
  covered the line one reads, and pen mode, a large PDF, covered answers and slides would each need a rule to hide it. Its picture is a sheet
  with a plus: the pen is pen mode.
- Closing the box gives the focus back to where somebody was typing, so undo and the other keys work on that text again.
- Where it is saved is said afterwards: "Saved to your quick notes" only once the server has all of it, else "Saved on this device".
  Where the device keeps nothing (ADR 2203), the box stays open until the server has the note, and says so when it could not be saved.
- While it is being written the text is in this tab's session storage and, with offline copies on, on the device: a reload or a phone that
  closes the app does not lose it.
- Later: "Move" as for every page, and for these pages "Add to a page…", which puts the note at the end of a page and trashes the note. The
  paragraphs keep their ids, so doing it again after a lost answer adds nothing. The pictures and files go with them (`POST /api/files/move`):
  a file is shown to whoever sees the page it belongs to, and nobody sees one in the trash. The server moves files only out of a private page the
  person sees and only to a page they may edit.
- No settings.

## Consequences
- No formatting in the box. The note is a page, so everything is possible once it is open.
- ⌘J is "Jump to selection" in Chrome on a Mac and the downloads on Windows. It can be changed in Settings › Shortcuts.
- A guest has no private section: with nothing but guest workspaces there is no quick note.
- The shortcut in the icon's menu is in English: a manifest has one language.

## Alternatives considered
- **All notes in one page**: easy to append, hard to move one out, and it grows without end (ADR 1040).
- **Appending to the daily note**: mixes two habits, and on a phone without a connection today's note may not be on the device.
- **The editor in a dialog**: half a second and 1 MB for a line of text.
- **The share menu saving at once**: any site could link to it (ADR 2263).

## References
- apps/web/src/lib/quickNote.ts, components/quickNote/, pages/Quick.tsx, pages/Clip.tsx
