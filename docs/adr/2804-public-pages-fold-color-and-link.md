# 2804. Public pages fold toggles, color code and link files

- Status: Accepted
- Date: 2026-12-25

## Context
On a public page toggles were always open, code had one color and no language name, and an attached file was a name without a
link (KNOWN-ISSUES PUB-1 to PUB-3). The editor has all three.

## Decision
- All three are done in the browser after the sanitizer (`lib/publicBody.ts`), as math, diagrams and charts already are. The
  server's HTML, the sanitizer's lists and the CSP stay as they are; nothing in this step parses HTML.
- **Toggles** start closed, as they do in the editor for someone who opens the page for the first time. The arrow (a button with
  `aria-expanded`) or the title opens them. Closed text is `hidden="until-found"`, so find-in-page opens it where the browser can.
  What is open stays open when the author's edit arrives. Paper and slides show everything.
- **Code** has the language's name, and the editor's highlighter and two themes. The highlighter loads only for a page with code
  in a language it knows. Lines and blocks that are slow to color stay in one color (ADR 2806).
- **Files**: the name links to the link's own address (`/api/public/<token>/…/f/<id>`), whose checks are unchanged: the link is
  open, its password was given, the page uses the file, and the file belongs to a page inside the link. The server leaves the
  address out for a file that would answer 404, in one pass over the HTML and one lookup inside the workspace for each 1,000
  files. Visitors who open the same page at the same moment share one render. A file at another address opens in a new tab.

## Alternatives considered
- `<details>` from the server: the block HTML is BlockNote's, and the editor and the slides read the same markup.
- Highlighting on the server: a highlighter in the server's memory for pages that are mostly read once.
- Toggles open at the start: nothing changes for old links, but a toggle is there to keep something out of the way.

## Consequences
- Pages shared before now show their toggles closed.
