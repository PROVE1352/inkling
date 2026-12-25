import { warmPrecache } from './precacheWarm'
import { noteServiceWorkerUpdate, setUpdateTransport } from './update'

// Service worker registration + update hand-off (docs/adr/0706-*, 0993-*, 2680-*, 2681-*).
// A deploy installs the new worker in the background, and it takes over at once: a tab keeps running its
// own build, whose files the new worker still has (public/push-sw.js), and the next load is the new one.
// Only then is the reload offered (components/UpdateBanner.tsx, store in lib/update.ts) or done by force
// mode, so that it is a plain reload. Taking over after the click made people wait for it: Chrome holds
// every request for a second while one worker replaces another that is running.
// Hand-rolled instead of `virtual:pwa-register` — that needs workbox-window, which is not a
// dependency of this package. The generated sw.js (registerType 'prompt') skips waiting on a
// {type: 'SKIP_WAITING'} message.

/** Long-lived SPA tabs never navigate, so ask the browser to look for a new sw.js hourly. */
const UPDATE_CHECK_MS = 60 * 60 * 1000
/** How long to wait for a new worker to finish installing (precache download) before giving up. */
const INSTALL_WAIT_MS = 30_000

let registration: ServiceWorkerRegistration | null = null
/** A newer worker is in charge: any reload brings its build. */
let replaced = false

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms))

/** Whether a worker is on its way in: downloading, or taking over from the one before. */
const incoming = (reg: ServiceWorkerRegistration) => !!reg.installing || !!reg.waiting || reg.active?.state === 'activating'

/**
 * Bring in the newest worker: its files first, several at once (lib/precacheWarm.ts), then the worker
 * itself, until it is in charge. Returns at once when the server has nothing new.
 */
async function fetchNewest(reg: ServiceWorkerRegistration, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  const before = reg.active
  await Promise.race([warmPrecache(), sleep(ms)])
  try {
    await reg.update()
  } catch {
    // offline / sw.js fetch failed — what came in earlier is used
  }
  takeOver(reg.waiting)
  while (incoming(reg) && Date.now() < deadline) await sleep(100)
  if (before && reg.active !== before) replaced = true // a page without a controller gets no controllerchange
}

/** Let an installed worker replace the one before it. */
function takeOver(worker: ServiceWorker | null): void {
  worker?.postMessage({ type: 'SKIP_WAITING' })
}

/** The registration, also before `load`, when an old build that has just opened hears of a new one. */
async function currentRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (registration || !('serviceWorker' in navigator)) return registration ?? undefined
  return navigator.serviceWorker.getRegistration('/').catch(() => undefined)
}

async function serverAnswers(): Promise<boolean> {
  try {
    await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' })
    return true
  } catch {
    return false
  }
}

/**
 * Reload into the newest build. Usually its worker is in charge already and a reload is all there is to do.
 * With the old one still in control a plain reload would be answered from the old precache: bring the new
 * one in first, and if none comes, unregister so the reload goes to the network. Always ends in a reload.
 */
export async function reloadToLatest(): Promise<void> {
  const reg = replaced ? undefined : await currentRegistration()
  if (reg) {
    await fetchNewest(reg, INSTALL_WAIT_MS)
    // The registration stays in use until this page unloads; the new page registers again. Offline it is
    // kept: without it the reload would end on the browser's error page.
    if (!replaced && (await serverAnswers())) await reg.unregister().catch(() => false)
  }
  window.location.reload()
}

/**
 * Download the new worker as soon as the server reports a new build. Settles when a reload would be quick:
 * the worker is in charge, or there is none to wait for.
 */
async function prefetchUpdate(): Promise<void> {
  const reg = await currentRegistration()
  if (reg) await fetchNewest(reg, INSTALL_WAIT_MS)
}

export function initPwa(): void {
  setUpdateTransport(reloadToLatest, prefetchUpdate)
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  const sw = navigator.serviceWorker

  sw.addEventListener('controllerchange', () => {
    replaced = true
    // Requests wait until the worker is activated: offer the reload after that.
    const worker = sw.controller
    const onState = () => {
      if (worker?.state === 'activating') return
      worker?.removeEventListener('statechange', onState)
      noteServiceWorkerUpdate()
    }
    worker?.addEventListener('statechange', onState)
    onState()
  })

  const watchInstalling = (worker: ServiceWorker | null) => {
    if (!worker) return
    const onState = () => {
      if (worker.state === 'installed') takeOver(worker)
      if (worker.state !== 'installing') worker.removeEventListener('statechange', onState)
    }
    worker.addEventListener('statechange', onState)
    onState()
  }

  const register = () => {
    sw.register('/sw.js', { scope: '/' })
      .then((reg) => {
        registration = reg
        // An update already waiting from an earlier visit, or one the navigation's own update
        // check started before this (deferred) registration ran.
        takeOver(reg.waiting)
        watchInstalling(reg.installing)
        reg.addEventListener('updatefound', () => watchInstalling(reg.installing))
        window.setInterval(() => {
          if (document.visibilityState === 'visible' && navigator.onLine) {
            void fetchNewest(reg, INSTALL_WAIT_MS)
          }
        }, UPDATE_CHECK_MS)
      })
      .catch(() => {
        // registration failure (private mode, blocked) — the app works without a SW
      })
  }
  // Register after load so the SW install (precache download) does not compete with first paint.
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}

// A lazy chunk of the build this tab was loaded from can disappear after a deploy (no SW, or
// the SW was replaced elsewhere). Reload once to pick up the new build instead of a blank route.
const RELOAD_KEY = 'inkling:chunk-reload'

export function reloadOnceForStaleChunk(err: unknown): never {
  let last = 0
  try {
    last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0)
  } catch {
    // storage unavailable — fall through and rethrow
  }
  if (Date.now() - last > 60_000) {
    try {
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
    } catch {
      // ignore
    }
    window.location.reload()
  }
  throw err
}
