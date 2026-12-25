# 2742. Callouts from Markdown start with their text; Notion callouts are callouts

- Status: Accepted
- Date: 2026-12-25
- Amends: 0960, 1500

## Context
Obsidian and GitHub write a callout as `> [!note]` with the body on the next line. The import kept that line break, so the callout began
with an empty line and was copied as `> [!note] \` (KNOWN-ISSUES PASTE-2). Notion's `<aside>` became a quote because the server had no
callout block when the importer was written (NOTION-1); it has had one since 1500.

## Decision
- Line breaks and spaces right after the marker are dropped, and so is the space a quote's soft break leaves in front of later lines. Text on
  the marker's line (an Obsidian title) stays the first line. Ordinary quotes are not touched.
- `<aside>` becomes a `note` callout with its emoji as text. Guessing the type from the emoji would be wrong as often as right.

## Consequences
- A callout that was meant to start with an empty line loses it when it comes back from Markdown.
- Lists inside a callout become lines, as in quotes. Notion callouts imported before stay quotes.
