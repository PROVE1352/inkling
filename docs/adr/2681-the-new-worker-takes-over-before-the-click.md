# 2681. The new worker takes over before the click; the old build's files stay while a tab needs them

- Status: Accepted (replaces the hand-off of [0706](0706-service-worker-update-and-precache.md) and [0993](0993-single-update-notice-and-sw-handoff-fix.md))
- Date: 2026-12-25

## Context
With everything downloaded (ADR 2680), a click on "Reload" still took about 1.3 s longer than a plain reload.
Measured step by step: about 0.15 s asking for `sw.js` again, then 1.0 s between `controllerchange` and the first byte of the
new page, then the page itself. The second is not Workbox deleting old files (a build with nothing to delete has it
too). Chrome waits a fixed second before it fires `activate` when the worker being replaced is running
(`ServiceWorkerRegistration::ActivateWaitingVersion(delay = true)`, `content/browser/service_worker/`), and holds
every request until `activate` is over. A page cannot shorten it.

ADR 0706 let the new worker wait for the click because taking over under an open tab deleted the files that tab
could still ask for.

## Decision
- An installed worker is told to take over at once (`takeOver` in `lib/pwa.ts`). The tab keeps running its build. The
  notice comes when the worker is activated, and the click is `location.reload()`.
- The old build's files stay. `public/push-sw.js`, which the generated worker imports before it adds its own
  listeners, stops the browser's `activate` event (Workbox deletes in it) and sends it again 10 s after a page load, once
  every open window was loaded by this worker. While yet another build is being installed it does nothing: both use one cache.
- A runtime route for `/assets/` in `vite.config.ts` answers a request for a file outside the worker's own list
  from the caches, else from the network.

## Alternatives considered
- Skip only the second `sw.js` request: saves 0.15 s of 1.3 s.
- Unregister on click and load from the network: no wait, but it ends the push subscription and offline use.
- Take over when the pointer reaches the button: too late for a one-second wait, and never on a phone.
- Workbox's `autoUpdate`: reloads by itself and deletes at once (ADR 0706).

## Trade-offs
- Requests of an open tab wait for that second once per deploy, in the background. Collaboration runs over the
  WebSocket and is not held.
- A reload with F5 or a new tab now opens the new build without the notice. Two tabs can run different builds side by side
  more often than before; they always could after one of them was updated.
- The worker keeps the ids of the windows it loaded in memory. When it was stopped in between and several windows
  are open, it cannot tell and keeps the files until a later load; each deploy adds about 2 MB until then.
- A tab two builds behind may miss a file if a window list was misread; `reloadOnceForStaleChunk` still covers it.

## Consequences
Click to app: 1.48 s before, 0.32 s after, against 0.21 s for a plain reload (medians of 6 interleaved runs, 45 ms per request).
The remaining 0.1 s is the first run of files that are not in the page's memory yet. After the click no static file
is asked of the server (3 before).

Checked in Chromium with real builds: two tabs (the old one loads all 36 of its own files after the swap without
asking the server, and opens a screen it had not loaded), two deploys before the click, offline after and before the
download, no service worker, force mode, a page without a controller, and an old build opened after the deploy.

## References
- apps/web/src/lib/pwa.ts, apps/web/public/push-sw.js, apps/web/src/lib/pushSw.test.ts, apps/web/vite.config.ts
