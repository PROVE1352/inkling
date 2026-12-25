# 2683. The link preview shows Markdown as text, tables as small tables

- Status: Accepted
- Date: 2026-12-25

## Context
The preview card shows the page's Markdown export line by line. Tables came out with their `| --- |` row, links as
`[[Title]]`, formulas as LaTeX and callouts as `[!warning]`.

## Decision
`lib/previewLines.ts` stays a line reader without a renderer, and knows more marks: a table of up to four columns
becomes a small table, a wider one lines of "cell · cell"; `[[Page|name]]` shows the name; a callout is one shaded
box; rules are left out. `lib/latexText.ts` writes a formula as one line of characters (`x₁² ≤ (a+b)/2`). Code
spans and code blocks stay as written.

## Alternatives considered
- Rendering the page read-only with the editor: hundreds of KB and a document load for a hover.
- KaTeX in the card: a lazy download on the first hover, for a line people only skim.

## Trade-offs
A formula with matrices or nested scripts is only roughly readable.

## References
- apps/web/src/lib/previewLines.ts, latexText.ts, apps/web/src/components/LinkPreview.tsx
