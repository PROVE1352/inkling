import { useEffect, useRef } from 'react'

/**
 * Runs `fn` when the tab is closed, reloaded or put aside: what waits for a pause goes into the document now. In the capture
 * phase, so it comes before the device copies write what they have (lib/offline/runtime.ts).
 */
export function useBeforeHide(fn: () => void): void {
  const ref = useRef(fn)
  useEffect(() => {
    ref.current = fn
  })
  useEffect(() => {
    const now = () => ref.current()
    const hidden = () => {
      if (document.visibilityState === 'hidden') now()
    }
    window.addEventListener('pagehide', now, { capture: true })
    document.addEventListener('visibilitychange', hidden, { capture: true })
    return () => {
      window.removeEventListener('pagehide', now, { capture: true })
      document.removeEventListener('visibilitychange', hidden, { capture: true })
    }
  }, [])
}
