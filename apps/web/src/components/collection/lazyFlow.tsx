import { lazy, Suspense, type ComponentProps } from 'react'
import { reloadOnceForStaleChunk } from '../../lib/pwa'
import { Spinner } from '../Spinner'

const View = lazy(() => import('./FlowView').then((m) => ({ default: m.FlowView }), reloadOnceForStaleChunk))

/** The flow view, loaded when a database is first looked at that way. */
export function FlowView(props: ComponentProps<typeof View>) {
  return (
    <Suspense
      fallback={
        <div className="flex justify-center py-16">
          <Spinner size={22} />
        </div>
      }
    >
      <View {...props} />
    </Suspense>
  )
}
