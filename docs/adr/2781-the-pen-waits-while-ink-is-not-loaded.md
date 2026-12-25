# 2781. The pen waits while the page's ink is not loaded

- Status: Accepted
- Date: 2026-12-25
- Amends: 1340 (strokes drawn before the load)

## Context
Nothing is saved until the page's ink has loaded, because a save without the base version would replace other people's strokes (ADR
1340). The pen kept writing all the same. Offline, or while the server did not answer, somebody could fill a page and lose all of it on
closing pen mode; the only word about it was one toast, and offline not even that, since a paused request is not an error.

## Decision
- For the first 5 s the pen writes as before, and what was drawn is merged when the ink arrives. A short gap stays unnoticed.
- After that, without the page's ink, pen and eraser do nothing. A bar above the tools says so and stays, with **Retry**; if strokes
  were drawn in the first seconds it adds that they are saved once the ink loads and lost if pen mode is closed before.
- The load is asked again every 10 s and when the connection returns. Retry also drops a request that hangs. A refusal (4xx) is not
  asked again by itself.
- Fingers still scroll. A stroke that is being drawn when the time runs out is finished.

## Consequences
- Up to 5 s of strokes can still be lost by closing at once. The bar names them.
- Ink that did load and then cannot be **saved** is a different case and unchanged (a toast, sent again with the next stroke).

## Alternatives considered
- **Keeping unsent strokes on the device**: needs its own store, owner and merge rules, as page copies have (ADR 2200). Worth doing
  next; until then not collecting strokes is honest.
- **Blocking from the first moment**: the ink usually takes a fraction of a second, and the first stroke would be swallowed.
