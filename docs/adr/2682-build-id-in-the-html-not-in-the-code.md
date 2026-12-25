# 2682. The build id is in index.html, not in the code

- Status: Accepted (changes where [0990](0990-build-id-and-version-header.md) puts the id)
- Date: 2026-12-25

## Context
The build id and the version were compiled into `lib/update.ts`. File names are hashes of their content, and a file
that imports a renamed file changes too. Two builds of the same source therefore differed in 62 of 116 precached
files (2.16 MB of 4.98 MB, 0.63 MB compressed), and a deploy that changed only the server made every client download them.

## Decision
`vite.config.ts` writes `<meta name="inkling-build">` and `<meta name="inkling-version">` into `index.html`;
`lib/update.ts` reads them. `build.json` and the `X-Inkling-Build` header stay as they were.

Two builds of the same source now differ in `index.html`, `sw.js` and `build.json` only. One changed line in the
entry file changes 36 files (0.52 MB compressed) instead of 62 (0.63 MB).

## Alternatives considered
- Stop the remaining chain (entry → every file that imports it) with an import map or an entry that nothing
  imports: an import map must be inline or external JSON the CSP allows and be in place before the first module; a
  separate entry needs manual chunk groups, which can change the order in which modules run. Not done: the files
  are fetched in the background (ADR 2680), so the gain is traffic, not waiting.

## Trade-offs
None known: the page and its code always come from the same precache or the same server build.

## References
- apps/web/vite.config.ts, apps/web/src/lib/update.ts
