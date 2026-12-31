import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useLocation, useNavigate, type Location } from 'react-router'
import { consumeAppEntry } from './prefs'

// On a wide window the settings of a person, a workspace and the server are a window over the app (docs/adr/2947-*).
// Their addresses are those of screens; what stands behind is the last place of the workspace, still mounted.

/** Same breakpoint as Tailwind's `sm`: at and above it the settings are a window. */
const WIDE_QUERY = '(min-width: 640px)'
export function useWide(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(WIDE_QUERY)
      mq.addEventListener('change', cb)
      return () => mq.removeEventListener('change', cb)
    },
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  )
}

const SETTINGS_SCREEN = /^\/w\/([^/]+)\/(settings|workspace-settings|admin)\/?$/
const IN_WORKSPACE = /^\/w\/([^/]+)(\/|$)/
const KEPT = 'inkling:behind-settings'

/** `at`: its place in the history of the tab, when it is known. */
type Behind = { location: Location; at: number | null }

const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx ?? null

const place = (pathname: string, search = '', hash = ''): Location => ({ pathname, search, hash, state: null, key: 'behind' })

/** After a reload the same place stands behind; opened by its address, the workspace's home does. */
export function readKept(raw: string | null, wsId: string): Behind {
  try {
    const kept = JSON.parse(raw ?? '') as { pathname?: unknown; search?: unknown; hash?: unknown; at?: unknown }
    if (typeof kept.pathname === 'string' && !SETTINGS_SCREEN.test(kept.pathname) && IN_WORKSPACE.exec(kept.pathname)?.[1] === wsId) {
      const text = (v: unknown) => (typeof v === 'string' ? v : '')
      return { location: place(kept.pathname, text(kept.search), text(kept.hash)), at: typeof kept.at === 'number' ? kept.at : null }
    }
  } catch {
    // nothing kept
  }
  return { location: place(`/w/${wsId}`), at: null }
}

/** How closing gets back: steps in the history, or null to go to the address instead. */
export const stepsBack = (at: number | null, now: number | null): number | null => (at !== null && now !== null && at < now ? at - now : null)

/** The settings screen that is open as a window: what to draw behind it and how to leave. Null on a phone and elsewhere. */
export function useSettingsBehind(wide: boolean): { wsId: string; screen: string; behind: Location; close: () => void } | null {
  const location = useLocation()
  const navigate = useNavigate()
  const last = useRef<Behind | null>(null)
  const [, wsId, screen] = SETTINGS_SCREEN.exec(location.pathname) ?? []

  useEffect(() => {
    if (wsId || !IN_WORKSPACE.test(location.pathname)) return
    last.current = { location, at: historyIndex() }
    const { pathname, search, hash } = location
    try {
      sessionStorage.setItem(KEPT, JSON.stringify({ pathname, search, hash, at: historyIndex() }))
    } catch {
      // storage unavailable: a reload shows the home behind
    }
  }, [location, wsId])

  if (wsId && wide && IN_WORKSPACE.exec(last.current?.location.pathname ?? '')?.[1] !== wsId) {
    let raw: string | null = null
    try {
      raw = sessionStorage.getItem(KEPT)
    } catch {
      // as above
    }
    last.current = readKept(raw, wsId)
    // "the page to open on startup" would lead away from the settings that were asked for
    consumeAppEntry()
  }
  const behind = last.current?.location
  return useMemo(() => {
    if (!wsId || !screen || !wide || !behind) return null
    return {
      wsId,
      screen,
      behind,
      close: () => {
        const steps = stepsBack(last.current?.at ?? null, historyIndex())
        if (steps !== null) navigate(steps)
        else navigate({ pathname: behind.pathname, search: behind.search, hash: behind.hash }, { replace: true })
      },
    }
  }, [wsId, screen, wide, behind, navigate])
}

/** Inside the window: how to close it. Null where the settings are a screen of their own (a phone). */
export const SettingsWindowContext = createContext<{ close: () => void } | null>(null)
export const useSettingsWindow = () => useContext(SettingsWindowContext)
