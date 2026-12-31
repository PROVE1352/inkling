// Shows the new-database start screen while something asked for it (lib/newDatabase.ts, docs/adr/2671-*). Mounted
// once in AppLayout; the screen itself is a chunk of its own, loaded the first time it opens.
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router'
import { closeNewDatabase, getNewDatabase, subscribeNewDatabase, type NewDatabaseRequest } from '../../lib/newDatabase'
import { usePresence } from '../../lib/motion'
// The styles of every database screen, loaded with the app's shell: a database is drawn on its own page, inside
// other pages and in this start screen, and the modules that draw it are also loaded by tests that run without a
// bundler, where a style sheet cannot be imported.
import '../collection/collection.css'

const StartScreen = lazy(() => import('./NewDatabase'))

export function NewDatabaseHost() {
  const request = useSyncExternalStore(subscribeNewDatabase, getNewDatabase)
  // the screen fades out with what it showed; the next request starts a fresh one
  const last = useRef<{ request: NewDatabaseRequest; key: number } | null>(null)
  if (request && last.current?.request !== request) last.current = { request, key: (last.current?.key ?? 0) + 1 }
  const { mounted, leaving } = usePresence(!!request)
  // back, or another page opened behind it: the place it was asked for is not on the screen any more
  const { pathname } = useLocation()
  const at = useRef(pathname)
  useEffect(() => {
    if (at.current !== pathname) closeNewDatabase()
    at.current = pathname
  }, [pathname])
  if (!mounted || !last.current) return null
  return (
    <Suspense fallback={null}>
      <StartScreen key={last.current.key} request={last.current.request} leaving={leaving} />
    </Suspense>
  )
}
