# 2741. Page links go out by the target's name and come back with their alias

- Status: Accepted
- Date: 2026-12-25
- Amends: 0201, 2100, 2122

## Context
Only vault sync wrote a page link as `[[Current title|shown]]`. A download wrote the shown text (`[[alias]]`), so a link to a renamed page
or with an alias of its own was text after an import, and imports did not know `[[Title|shown]]` at all (KNOWN-ISSUES LINK-7). An agent
that edited a paragraph with such a link and sent `[[alias]]` back removed the link.

## Decision
- **Import, everywhere** (`resolveWikiLink`): the whole text is a title first, then it is cut at the last `|` whose left part is a page.
  `[[A|B]]` keeps meaning a page titled `A|B`. Vault sync uses the same code; its own step, which also cut the text of ordinary links at a
  `|`, is gone.
- **Download** (`notation=file`: single `.md` and zip): `[[Title]]`, or `[[Title|shown]]` when the text differs. In a zip the name is the
  page's file name (`Plan (2)`, without characters a file cannot have), since that is its title after the import.
- **A target the reader cannot see** (hidden, in the trash, another workspace) is written by its shown text only, as before.
- **Agent reads and plain Markdown are unchanged.** A section's version and the section index are made from that text: with the target's
  title in it, renaming a page would change the version of every section that links to it, and the text would differ per reader.
- **Agent writes** (`withPageLinks`): a `[[text]]` that is no title finds the link this page already has under that text. A real title
  wins; a text that two links with different targets share finds none. The page is read only when such a text is there.

## Consequences
- Agents still see `[[alias]]` without the target's name, and cannot carry such a link to another page.
- An alias with `[` or `]` cannot be written in this form and stays text after an import.
- `check_notes` finds the page behind an old `[[Title|shown]]` that was imported as text.
