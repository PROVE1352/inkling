# 2650. Comments draw links, bold, code and line breaks

- Status: Accepted
- Date: 2026-12-25

## Context
Comments are stored and shown as plain text. People and agents write `**bold**`, `` `code` `` and addresses in them anyway, and
saw the marks: an address could not be opened, a pasted command could not be told from the words around it.

## Decision
- The stored text stays as it is typed, and so do the REST and MCP answers. Only the screen changes.
- `apps/web/src/lib/commentMarkup.ts` reads the text into a small tree: http(s) links, `**bold**`, `` `code` ``, fenced code
  blocks, line breaks. Headings, lists, tables, pictures, italics and `[text](address)` are text. An address inside
  `[text](address)` is linked by itself, so the target is always what is read.
- `CommentBody.tsx` turns the tree into React elements. No HTML string is made from a comment at any point.
- A link is only made of a text that starts with `http://` or `https://` and that `URL` parses to such an address with a host.
  It ends at white space, quotes, angle brackets and characters that turn the text direction. Punctuation, a bracket the address
  did not open and a Korean particle right after it (`https://a.example을`) stay outside. Links to a page here move in the app.
- Marks pair inside one line. Code wins over bold; bold does not nest; a mark without a partner, or beside an ASCII letter or digit
  on its outer side (`2**3`), is text.
- Previews (the bell, the Threads view, Later, the tooltip of the badge beside the text) show one line without the marks. The server
  cuts them at 200 characters, so a mark whose partner was cut off goes too.

## Consequences
- Each rule looks at a character a fixed number of times. `commentMarkup.test.ts` parses 100,000 characters of 23 repeated
  patterns (stars, backticks, fences, address starts, brackets), 25 times the longest comment.
- Push messages, mail, Slack and webhooks still carry the text with its marks.
- Mentions stay the `@name` text they were.

## Alternatives considered
- **The page editor's Markdown**: headings and tables in a 280 px panel, and a parser that produces HTML.
- **Storing a rich format**: a migration, and another format for agents to write.
- **`[text](address)` as a link**: hides where the link goes, in a text that others write.
