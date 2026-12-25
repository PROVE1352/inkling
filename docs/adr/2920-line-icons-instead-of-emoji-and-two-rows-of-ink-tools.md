# 2920. Line icons instead of emoji, and two rows of ink tools on a phone

- Status: Accepted
- Date: 2026-12-25
- Relates to: 1340 (clearing all ink takes two presses), 2690 (menus)

## Context
Most of the app uses the line icons of `components/Icons.tsx`, but some places still used emoji or arrow characters as icons:
the pen, highlighter and eraser of the ink toolbar, page kinds in four lists, the comment badge, the star, the suggestion
mark, "back" links and the move-up buttons. An emoji looks different on every system, has its own colours in both themes and
does not line up with the text next to it. The ink toolbar also showed a build marker, was wider than a phone ("Done" was cut
off) and lay over the server line at the foot of the screen.

## Decision
- What the app draws is a line icon: same stroke, `currentColor`, 12–18 px. New ones: highlighter, eraser, undo, arrows up and
  down, home, warning.
- Emoji that a person picked stay (page icons, statuses, template icons), and so does the text of pages (callouts, checkboxes in
  a preview, `📅` as the date mark of a task).
- `[[` and `@` lists show an icon on every row (person, agent, kind of page), so the titles start at the same place.
- The ink toolbar is one row, and two rows under 640 px: tools, undo, clear and Done above; colours, widths and the count
  below. Buttons are 44 px high under a finger. The chosen tool is marked as chosen things are elsewhere (accent on its soft
  background). Colours are named ("Red") for screen readers instead of `#ef4444`. The build marker is gone: the running build
  is in Settings › About, and an old bundle announces itself (0991, 0993).
- The server line writes its height into `--nd-foot`. What is fixed to the foot of the window (ink tools, toasts, the
  new-version notice) adds it to its distance from the edge.

## Alternatives
- *An icon library*: a dependency for a few shapes.
- *A toolbar that scrolls sideways on a phone*: Done would still start out of sight.
- *Hide the server line in pen mode*: it is the only notice of a failing backup.

## Consequences
- `lib/uiText.test.ts` fails when an emoji is used in a component; places where people pick one are listed there.
