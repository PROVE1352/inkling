import { useSyncExternalStore } from 'react'

// The row opened beside the page (components/collection/RowPeek.tsx, docs/adr/2832-*). A store and not
// state of the block that opened it: the block may be moved or redrawn by someone else meanwhile.
export type RowPeekTarget = { wsId: string; rowId: string }

let current: RowPeekTarget | null = null
const listeners = new Set<() => void>()

function set(next: RowPeekTarget | null) {
  current = next
  for (const l of listeners) l()
}

export const openRowPeek = (target: RowPeekTarget) => set(target)
export const closeRowPeek = () => set(null)

export function useRowPeek(): RowPeekTarget | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => current,
    () => null,
  )
}
