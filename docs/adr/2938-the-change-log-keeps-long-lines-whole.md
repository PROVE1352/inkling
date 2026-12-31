# 2938. The change log keeps long lines whole

- Status: Accepted
- Date: 2026-12-25

## Context
An agent's change to a long paragraph could not be reverted, and the preview said that someone had changed it afterwards although nobody had.

The change log takes the text of a section from its index parts, joined by line breaks. A part ends at a line, but a line of more than 600 tokens (600 Korean
characters, 2,400 English ones) is cut every 600 characters. So the logged text had line breaks that the page has not, the revert did not find the paragraph
in the page, and took it for one that was edited. It is the same for every kind of block that is one line: a list item, a quote, a row of a table, a line of
code. A long section of short lines was right.

When a cut went through an emoji, its halves are not valid JSON for Postgres: the change was not logged at all, only an error in the server's log.

When no version of the page had the paragraph either, the pieces were brought back as paragraphs of their own.

## Decision
- **`joinParts` makes the body out of its parts.** A piece of a cut line is known by its length. Another line can have that length too, so the reading is
  checked against the section's version, a hash of heading path and body that each part carries. If no reading fits, the parts are joined by line breaks as before.
- **A revert knows the older rows** by the same rule the other way round: `asLoggedInPieces` gives the text of a block as an older row would have it, and it has
  to be equal, character for character. Nothing is guessed from the pieces.
- **Spaces at the end of a paragraph** gave the same wrong answer: the log has them between other blocks, the revert compared without them. It knows both now.
- **Pieces of a paragraph that neither the page nor a version has** are not written. The change stays as it is with the reason `in_pieces`.
- A cut never goes through the middle of a character (an emoji is two units of a JavaScript string).
- The label of what stays is "Kept", without a reason: each one has its own reason below it.

## Alternatives considered
- **Keeping the section's text beside its parts**: doubles the text of the index for a few long lines.
- **Comparing without line breaks**: a person who splits a paragraph where it was cut would not be seen.
- **Rewriting the older rows**: they leave the log after 30 days, and the text to check them against is often gone.

## Trade-offs
- A section whose parts fit no reading costs up to 8 million characters of hashing, about 50 ms, each time it is logged. That takes a part written before this
  version with half a character at its end, or a page over the index limit.
- In the change feed an older row and a newer one of the same long paragraph can differ by the line breaks alone.

## Consequences
- The index itself is as before, but for pages with a character on a cut: they are indexed again when they are next read or opened.
- Tests: `context/joinParts.test.ts`, `mcpTools/revert.db.test.ts` (long paragraphs).
