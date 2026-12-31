# 3074. Open questions stand first in Threads and on rows, and their text is one visible line

- Status: Accepted
- Date: 2026-12-25

## Context
A bell item is read once. A question that waits has to be found again, and its text ends up on a lock screen, in a mail and
on a button.

## Decision
- `GET /threads` has `questions`: what waits for the reader in the workspace, oldest first, only on pages they can see now. The Threads view
  shows them above the list with their buttons, and the badge counts them. They are not repeated below. No new screen.
- A row of a database has `openQuestions` while a question about it waits (`GET /pages/:id/collection`, in the ETag as well), and `query_rows` names
  those rows in one line.
- **Options are stored as they are shown**, one line of visible text, because a pick is posted in the person's name and other agents read all of
  it. Removed by Unicode property, not by a list: `C` (control, format, private, unassigned), `Default_Ignorable_Code_Point` (variation
  selectors, tag characters, Hangul fillers) and the few blank glyphs in neither. A joiner or variation selector stays only inside an emoji
  sequence of `RGI_Emoji`. Options that show nothing are refused, and so are two that look the same (NFKC, without case).
  The question keeps its line breaks. Bell excerpts, push texts and mail subjects of every kind go through the same functions (`notify/plainText.ts`).
- The bell shows the address of a link in a question. Push and mail put "[link]" in the place of every address: there the question comes in the
  name of the reader's own AI, and the device makes addresses pressable.
- Threads is hidden in the sidebar unless chosen. While a question waits it shows at its place.
- The buttons look alike. A line under them says that a pick is posted as a reply and nothing else changes.

## Consequences
- Persian and some Indic words that need U+200C or U+200D between letters lose it in options, questions and notification texts. They stay readable.
- Letters of other scripts that look like Latin ones are not compared: they are visible, and a reader of the text sees the same letters.

## Alternatives
- **A screen for questions.** There are at most a few; a place people already look at is better.

## References
- apps/server/src/questions.ts (`openQuestions`, `openQuestionCounts`), apps/web/src/components/comments/OpenQuestions.tsx
- 1412, 2223
