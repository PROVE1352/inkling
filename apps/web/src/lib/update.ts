import {
  DEV_BUILD,
  forceDecision,
  inCooldown,
  isBuildMismatch,
  normalizeMode,
  type UpdateMode,
} from './updatePolicy'

// Client/server version check and update handling (docs/adr/0990-0993).
//
// Two independent signals put the tab into "update available":
//   1. build: an /api response carries X-Inkling-Build different from the id in this tab's
//      index.html (noteServerBuild, called from api.ts). Works with or without a service worker.
//   2. sw: a new service worker took over this page (lib/pwa.ts).
// Both feed this one store, rendered by components/UpdateBanner.tsx at the app root — so the
// notice exists on every route (login, settings, public pages) and is shown once.
//
// UPDATE_MODE (server env, read from GET /api/version):
//   prompt (default) — banner "A new version is available · Reload".
//   force — reload by itself once nothing local is unsaved (collab docs acknowledged, no API
//           mutation in flight, user idle); a tab opened on an old bundle reloads at once. Falls
//           back to the banner after FORCE_MAX_WAIT_MS or when an automatic reload just happened
//           (loop guard, sessionStorage).

// Both are written into index.html by vite.config.ts and not into the code (docs/adr/2682-*): there, a new
// id renamed the entry file and with it every file that imports it, on each deploy.
const shellMeta = (name: string): string | null =>
  typeof document === 'undefined' ? null : document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') || null

/** Build id of the index.html this tab runs; 'dev' in the dev server and tests. */
export const CLIENT_BUILD: string = shellMeta('inkling-build') ?? DEV_BUILD
/** Release version of this build (apps/web/package.json); 'dev' in the dev server and tests. */
export const CLIENT_VERSION: string = shellMeta('inkling-version') ?? 'dev'

export type UpdateSnapshot = {
  /** A newer build exists (server header or service worker). */
  available: boolean
  /** The banner should be shown now. */
  bannerVisible: boolean
  /** A reload is being prepared (service worker swap in progress). */
  applying: boolean
  mode: UpdateMode
}

let mode: UpdateMode = 'prompt'
let modeKnown = false
let available = false
let applying = false
let autoApplying = false
let dismissed = false
/** The new build is on this device (or as good as): "Reload" is quick from here on. */
let ready = false
/** Counts the builds being fetched: a wait that belongs to an older one says nothing. */
let fetching = 0
let forceGaveUp = false
let lastServerBuild: string | null = null

let snapshot: UpdateSnapshot = { available: false, bannerVisible: false, applying: false, mode }
const listeners = new Set<() => void>()

function emit() {
  const bannerVisible =
    // Hidden until the mode is known (main.tsx sets 'prompt' if /api/version fails), so a
    // force-mode tab that reloads right away never flashes the banner.
    // A force-mode automatic reload stays silent (no flash of the banner during the SW swap).
    available && ready && !dismissed && modeKnown && (mode === 'prompt' || forceGaveUp || (applying && !autoApplying))
  const next: UpdateSnapshot = { available, bannerVisible, applying, mode }
  if (
    next.available === snapshot.available &&
    next.bannerVisible === snapshot.bannerVisible &&
    next.applying === snapshot.applying &&
    next.mode === snapshot.mode
  ) {
    return
  }
  snapshot = next
  for (const l of listeners) l()
}

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getUpdateSnapshot(): UpdateSnapshot {
  return snapshot
}

// ---------------------------------------------------------------------------
// Hooks into the rest of the app (set from main.tsx / pwa.ts, no imports back into them)
// ---------------------------------------------------------------------------

type Reloader = () => Promise<void>
let reloader: Reloader = async () => {
  window.location.reload()
}
let prefetcher: () => Promise<void> = async () => {}
const safetyChecks: Array<() => boolean> = []

/** pwa.ts: how to reload into the new build (service worker swap) and how to start fetching it. */
export function setUpdateTransport(reload: Reloader, prefetch: () => Promise<void>): void {
  reloader = reload
  prefetcher = prefetch
}

/** Extra "safe to reload" conditions (e.g. no React Query mutation in flight). */
export function addUpdateSafetyCheck(check: () => boolean): void {
  safetyChecks.push(check)
}

let collabPendingCheck: () => boolean = () => false
/** collabSocket.ts: whether some collaborative document has unacknowledged updates. */
export function setCollabPendingCheck(check: () => boolean): void {
  collabPendingCheck = check
}

// ---------------------------------------------------------------------------
// Signals
// ---------------------------------------------------------------------------

const READY_WAIT_MS = 20_000

/** Mark "update available". A new signal re-arms a dismissed banner. */
function markAvailable(prefetch: boolean): void {
  available = true
  dismissed = false
  // Fetch the new build first and offer the reload when it is here (lib/pwa.ts): shown at once, the notice
  // made people wait for the download after their click. A second deploy takes the notice back until that
  // one is here too. READY_WAIT_MS is for a line too slow for that.
  const turn = ++fetching
  if (prefetch) {
    ready = false
    const show = () => {
      if (ready || turn !== fetching) return
      ready = true
      emit()
      startForce()
    }
    window.setTimeout(show, READY_WAIT_MS)
    prefetcher().then(show, show)
  } else ready = true
  emit()
  startForce()
}

/** api.ts: every /api response. Cheap: one header read + string compare. */
export function noteServerBuild(headers: Headers): void {
  const server = headers.get('x-inkling-build')
  if (!isBuildMismatch(CLIENT_BUILD, server)) return
  if (available && server === lastServerBuild) return
  lastServerBuild = server
  markAvailable(true)
}

/** pwa.ts: a new service worker controls this page; a reload brings its build. */
export function noteServiceWorkerUpdate(): void {
  markAvailable(false)
}

/** main.tsx: GET /api/version answered. */
export function setUpdateMode(value: unknown): void {
  mode = normalizeMode(value)
  modeKnown = true
  emit()
  startForce()
}

/** Banner "Later": hide until the next signal (new deploy / new service worker) or 30 minutes. */
export function dismissUpdate(): void {
  dismissed = true
  emit()
  window.setTimeout(() => {
    if (!dismissed) return
    dismissed = false
    emit()
  }, 30 * 60 * 1000)
}

// ---------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------

const AUTO_RELOAD_KEY = 'inkling:update-reload'

function lastAutoReload(): number {
  try {
    return Number(sessionStorage.getItem(AUTO_RELOAD_KEY) ?? 0) || 0
  } catch {
    return 0
  }
}

function rememberAutoReload(): void {
  try {
    sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now()))
  } catch {
    // storage unavailable — the loop guard is best effort
  }
}

/** Reload into the new build (banner button, or force mode at a safe moment). */
export async function applyUpdate(auto = false): Promise<void> {
  if (applying) return
  applying = true
  autoApplying = auto
  emit()
  if (auto) rememberAutoReload()
  try {
    await reloader()
  } catch {
    window.location.reload()
  }
}

// ---------------------------------------------------------------------------
// Force mode
// ---------------------------------------------------------------------------

const bootAt = Date.now()
let userActed = false
let lastActivityAt = 0
let forceTimer = 0
let waitingSince = 0

if (typeof window !== 'undefined') {
  const onActivity = () => {
    userActed = true
    lastActivityAt = Date.now()
  }
  for (const type of ['keydown', 'pointerdown', 'input', 'compositionupdate', 'wheel'] as const) {
    window.addEventListener(type, onActivity, { capture: true, passive: true })
  }
}

function giveUp(): void {
  window.clearInterval(forceTimer)
  forceTimer = 0
  forceGaveUp = true
  emit()
}

function stepForce(): void {
  const decision = forceDecision({
    now: Date.now(),
    bootAt,
    userActed,
    lastActivityAt,
    collabPending: collabPendingCheck(),
    mutating: !safetyChecks.every((c) => c()),
    waitingSince,
  })
  if (decision === 'wait') return
  if (decision === 'give-up') {
    giveUp()
    return
  }
  window.clearInterval(forceTimer)
  forceTimer = 0
  void applyUpdate(true)
}

function startForce(): void {
  if (mode !== 'force' || !modeKnown || !available || !ready) return
  if (forceTimer || applying || forceGaveUp) return
  // Loop guard: an automatic reload a moment ago did not bring the new build (stale cache/CDN,
  // a server mid-rollout) — stop reloading and let the user decide.
  if (inCooldown(lastAutoReload(), Date.now())) {
    giveUp()
    return
  }
  waitingSince = Date.now()
  forceTimer = window.setInterval(stepForce, 1000)
  stepForce()
}
