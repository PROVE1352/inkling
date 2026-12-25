# 2806. Code is colored in a worker that can be stopped

- Status: Accepted
- Date: 2026-12-25
- Amends: 0704 (Shiki was loaded by the page), 1222 (code in both themes), 2804 (code on public pages)

## Context
The highlighter's grammars are regular expressions, and some take time that grows with the square of a line's length, or doubles
with every few characters. One line of 99,000 characters (`a::a::...` as C++) kept a tab busy for more than a minute; sixty
characters of CSS (`a\a\a\...`) take 35 seconds. CSS, SCSS, Less and C# are known to have such inputs, and nobody can say the
other forty languages do not. In the editor it happens as soon as the page opens, on a public page to whoever follows the link.
Limits inside the highlighter (length of a line, time per line) do not help: it is one call of one expression, and a thread
cannot interrupt itself.

## Decision
- **Shiki runs only in a Web Worker** (`lib/codeWorker.ts`), for the editor and for public pages. `lib/codeColors.ts` sends it one
  block at a time. A block that takes more than 1.5 s after its grammar has loaded ends the worker (`terminate()`): the block
  stays in one color, the next ones go on with a new worker, and the same text is not tried again in this tab.
- **Limits for a page**: 6 s of coloring in all. An editor stays open for hours, so it gets them again after a minute, and typing
  in a block that was colored before is not counted. Not read at all: lines of 1,000 characters or more, and code of more than
  100,000. Code that would become more than 30,000 colored pieces stays plain, because drawing them holds up the page itself.
- **No worker, no colors.** Where one cannot be made (an old browser, a policy, the first use without a connection) code stays in
  one color. It is never read on the page's own thread. It is tried again 30 s later at the earliest.
- **Editor** (`lib/editorCode.ts`): BlockNote's plugin (prosemirror-highlight 0.15) also takes a Promise, but then a block has no
  colors until every block has its own, so it would flicker with each key, and one slow block would hold up the others. It gets
  an answer at once instead: the colors of this text when they are known, or those from before the edit moved along with it.
  When the worker answers, the plugin's cache entry for that block is dropped and it asks again. This waits for the end of a
  composition (Korean, Japanese, Chinese). Code that was given up is tried again 3 s after the last key.
- PDF export waits for colors that are on their way, within the limit it has for diagrams.
- **CSP**: unchanged. The app's policy has `worker-src 'self' blob:`, and this worker is a file of the app's own origin.
- The worker, Shiki's core and the grammars are under `assets/lazy/`: fetched on first use and kept by the service worker after that.

The server never colors code: Shiki is not among its dependencies.

## Alternatives considered
- Shorter limits inside the highlighter: this was the first version. Sixty characters are enough to get past any of them.
- Leaving out CSS, SCSS, Less and C#: the most used of them is CSS, and the list is only what a search has found so far.
- An engine without backtracking: Shiki's grammars need lookbehind and backreferences. Oniguruma as WebAssembly backtracks too,
  adds 0.6 MB and needs `wasm-unsafe-eval`.
- Coloring on the server: the same input would stop everyone's server instead of one tab.
- Decorations of our own instead of the plugin's cache: ProseMirror's packages are not dependencies of the web app.

## Consequences
- Colors come a moment after the text when a page opens (numbers in docs/PERFORMANCE.md).
- `editorCode.ts` relies on three details of prosemirror-highlight: the plugin's key, `cache.remove` and the refresh message. If
  an upgrade changes them, colors come only after an edit; a test runs the real plugin.
- A second copy of the small token code is in the worker's bundle.
- Diagrams (Mermaid) and formulas (KaTeX) are still drawn on the page's thread, within the size limits of ADR 2105 and 0997. No
  input was found that never ends, but a class diagram of 50,000 characters holds up the page for 8 s and a Git graph for 6 s.
  Mermaid needs the page to measure text and cannot move to a worker.
- Pasting: BlockNote's question whether text is Markdown doubles its time with every column of a table row that has no closing
  bar. `lib/paste/markdownNotation.ts pasteOptions` does not ask it for such rows.
