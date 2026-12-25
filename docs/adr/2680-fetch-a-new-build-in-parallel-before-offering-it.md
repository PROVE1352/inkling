# 2680. A new build is fetched several files at a time, before the reload is offered

- Status: Accepted
- Date: 2026-12-25

## Context
"Why does updating take so long": Workbox installs its precache one file after another. For 116 files that is one
round trip each: 7.6 s one at a time against 1.2 s with eight at a time over a home line. The notice came up as
soon as an API response carried the new build id, so people clicked "Reload" while the download had only started
and watched the spinner for the rest of it.

## Decision
- `lib/precacheWarm.ts`: when a new build is heard of, the page reads `/sw.js`, takes the content-hashed files that
  no cache has yet and fetches them eight at a time. They are immutable, so they stay in the HTTP cache, where the
  worker's own one-by-one install finds them.
- `lib/update.ts`: the notice appears when the build is here (`ready`), or after 20 s on a line too slow for that.
  A second deploy takes the notice back until that build is here too. Force mode waits the same way: it used to
  start its reload at once and then wait for the download with the page still open to typing.
- `lib/pwa.ts`: a click while offline no longer unregisters the worker when there is no new one. Without a worker
  the reload ended on the browser's error page.

## Alternatives considered
- An own service worker with a parallel install (`injectManifest`): needs the Workbox modules as direct
  dependencies and gives up the generated worker for the same result.
- Showing the notice at once with a progress figure: still asks people to wait.

## Trade-offs
The notice comes a few seconds later than the deploy is noticed.

## Consequences
A failed fetch changes nothing: the worker asks for the file again by itself.

## References
- apps/web/src/lib/precacheWarm.ts, update.ts, pwa.ts; ADR 0991, 0993, 2681
