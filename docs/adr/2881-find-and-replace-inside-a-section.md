# 2881. Find and replace inside a section

- Status: Accepted
- Date: 2026-12-25

## Context
An agent that wants to change a sentence had to send its whole section again. In 324 `replace` edits of agents on one machine
the median edit changed 19% of the text it sent, and these edits were 42% of everything the models wrote. Rewriting also
risks changing sentences nobody asked about.

## Decision
- **`find` next to `mode=replace`**, in `patch_section`, `patch_sections`, their REST routes and `inklingctl edit --find … --with …`.
  `markdown` is the new text, empty to remove the old one. With another mode `find` is refused: a `delete` that ignored it
  would remove the section.
- **Exactly once.** The text is looked for in the section's Markdown as `read_page` prints it. Not there, or several times:
  nothing is written, and the closest lines (at most three, 240 characters each) come back as untrusted data, recorded as a
  read of that section. Only `\` escapes and hidden characters, which a reader does not see, are looked past; other
  differences (bold marks, link targets) are shown and not guessed, because a guess would drop them.
- **No `baseVersion` needed**: the text found is the check that the agent saw what it changes. One that is given is checked.
- **The write is the section replace of before.** The new section text and the version it was made from go down the same path:
  lock, review policy and suggestion, claims, suggest-only, AI step, minimal edit, conflict. If somebody changed the section in
  between, the tool looks again, up to three times.
- **Plain text changes the block itself.** The Markdown agents read has no escapes: a paragraph `# 5 * 3 * 2` typed as text would
  come back as a heading. When old and new text are plain and inside one run of text, the run is changed and the block is
  not parsed again. Suggestions store Markdown and still have this limit, as they had.
- **Several finds in one section of a batch** are one replace, applied in order.

## Alternatives
- **A mode `edit`**: a second meaning for `markdown` either way, and one more word in every list of modes.
- **Ignore formatting when matching**: the replacement would land over marks and links the agent did not know about.
- **Search the whole page**: the section is known from the read, and a page has more chances for a second hit.

## Consequences
- Arguments of a one-phrase change: median 406 → 44 estimated tokens (English), 641 → 56 (Korean); `docs/PERFORMANCE.md`.
- A text quoted from `find_context` may miss formatting marks; the answer shows the line as it has to be written.
- An older server ignores `find`. It then refuses the call for its missing `baseVersion`, so nothing is lost; `inklingctl`
  does not take `--find` and `--base` together for that reason.

## References
- apps/server/src/context/findReplace.ts, routes/context.ts, routes/sectionBatch.ts, mcpTools/findReplace.db.test.ts
