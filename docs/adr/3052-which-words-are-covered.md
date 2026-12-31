# 3052. Which words are covered

- Status: Accepted
- Date: 2026-12-25

## Context
Bold is used for answers, but also for headings, labels, numbering and whole paragraphs. Markdown import splits one bold
phrase around a formula or inline code, which cannot be bold in the editor.

## Decision
Lengths are counted in half-width units (Hangul 2, Latin 1).

- **Covered**: bold and highlighted text in paragraphs, lists, to-dos, toggles, quotes, callouts and body cells of tables.
  Bold inside a link too; the link itself does nothing in this mode.
- **Not covered**: headings, a table's header cells, code blocks, mentions, display formulas, other pages shown inside this
  one, charts and database views. A colour set on a whole block is not a highlight.
- **A bold line used as a heading** is not covered: a paragraph that is all bold, up to 40 units, without a sentence end, with
  something other than another such line under it.
- **One cell or two**: marked pieces that touch are one cell, also with letters between them that belong to the same word
  (**이**분**탐색**). Words with a space, a slash or a comma between them are separate. A formula or inline code goes
  with the bold words when it stands between two of them or touches one; beside them it stays readable. A mention or a line
  break ends a cell.
- **Ends**: spaces and `, . : ; ·` at the ends stay outside. Punctuation alone and numbering at the start of a line ("1.",
  "①") are no answers; a sign like ≤ is.
- **Long** (over 80 units, two lines on a 390 px phone): the first word stays as the cue and the rest is covered. If a part
  of a phrase over 40 units is marked twice, bold and highlighted, and that part is at most half of it, only the part is.
- **Mostly bold** (more than half of the page's running text): bold phrases over 40 units are left as they are, since whole
  sentences say nothing about what matters. Short bold and every highlight are still covered. If nothing is left, the menu
  does not offer the mode.

Five made-up lecture notes (Korean; tables, lists, formulas, callouts), counted in the running app:

| Note | Bold share | Bold pieces | Cells | Useful |
|---|---|---|---|---|
| N1 few bold words | 4% | 4 | 4 | 4 |
| N2 a usual summary by an agent | 23% | 20 | 19 | 17 |
| N3 tables | 29% | 17 | 17 | 16 |
| N4 formulas and callouts | 20% | 15 | 14 | 14 |
| N5 whole sentences bold | 86% | 11 | 3 | 3 |

54 of 57 cells are useful. The other three: a lead-in ("**주의:**"), an exercise number and the number of a source.

## Alternatives
- *A list of label words to skip* ("주의", "Note"): one list per language, and "**조건**" is a label on one page and the answer
  on the next.
- *A limit in drawn lines*: the cells of a page would differ between a phone and a desktop.

## Consequences
- The rules are in `findAnswers` alone; the menu and the mode ask the same function.
