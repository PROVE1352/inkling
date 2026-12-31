import { useCallback, useRef, type RefObject } from 'react'
import type { CollisionDetection } from '@dnd-kit/core'

type Point = { x: number; y: number }

/**
 * Where the pointer is on the screen during a drag, for the handlers that ask what is under it. An event's `delta`
 * is no measure of that: the distance the list scrolled under the drag is in it, and a touch start has no clientX to
 * add it to. dnd-kit gives the pointer to its collision detection, at every step before the handlers run.
 */
export function usePointerAt(detect: CollisionDetection): [CollisionDetection, RefObject<Point | null>] {
  const at = useRef<Point | null>(null)
  const detection: CollisionDetection = useCallback(
    (args) => {
      at.current = args.pointerCoordinates
      return detect(args)
    },
    [detect],
  )
  return [detection, at]
}
