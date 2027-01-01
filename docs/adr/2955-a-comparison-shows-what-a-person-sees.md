# 2955. A comparison shows what a person sees

- Status: Accepted
- Date: 2026-12-27

## Context
The version history, the activity screen and suggestions compared the Markdown of a page line by line. A table was a wall of bars and dashes,
and one longer cell changed the spaces of every row, so the whole table was red and then green again. Pictures were file names of a hundred
characters, which a user took for a token that had leaked, and columns were comments in angle brackets. What had changed could not be found.

## Decision
- The server sends whole lines (`displayOps`), with tables written without the spaces that line them up. The feed of agents keeps its own form (0933).
- The web app turns the script into **blocks** (`lib/diff.ts`): a line that was changed is shown once with the words that went and came; a table is a table in which
  only the changed cells have a colour, a new column is one change, and rows that stayed are a number; a picture is a small picture. Marks of columns are no text:
  one short line says that columns were made, removed or resized.
- Above it stands how many places changed, were added and removed. Of the unchanged text one block next to each change stays; the rest unfolds on a press.
- "Show snapshot" draws a version the same way, without colours.
- **Nothing a suggestion brings is hidden.** Only the exact marks of columns are taken out. An unknown comment or tag is shown as written, and the address of a link is
  shown where it is new or another one. A picture of another site is named, not loaded.
- Since 0.47.2 the parts of a suggestion one may pick (1621) are drawn the same way (`ChangeView`). A part that changes only signs nobody sees on the page, such as `*` for `-`
  before an item, is shown as it is written, both texts: a part never looks empty.

## Alternatives considered
- **The page as the editor draws it, with colours over it**: a second read-only editor for both versions, and nothing to show for text that is gone.
- **Two texts side by side**: too narrow beside the list of versions, and the eye has to find the difference itself.

## References
- apps/web/src/lib/diff.ts, apps/web/src/components/DiffView.tsx, apps/server/src/context/diff.ts
- 1004, 0933
