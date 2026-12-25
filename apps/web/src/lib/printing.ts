// "Printing" as state (docs/adr/2783-*): from the moment somebody exports a PDF until the dialog is done.
// Blocks that load their data only when they come on screen load it now, wherever they are, and mark
// what is not there yet with `data-print-pending`; lib/printPage.ts opens the dialog once none is left.
import { useSyncExternalStore } from 'react'

let printing = false
const listeners = new Set<() => void>()

export function setPrinting(on: boolean): void {
  if (printing === on) return
  printing = on
  for (const l of listeners) l()
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const read = () => printing

export function usePrinting(): boolean {
  return useSyncExternalStore(subscribe, read, read)
}

const CHECK_MS = 50

/** Resolves once nothing under `root` is marked as still loading, or after `maxMs`. */
export async function printContentReady(root: ParentNode, maxMs: number): Promise<void> {
  const end = Date.now() + maxMs
  while (root.querySelector('[data-print-pending]') && Date.now() < end) await new Promise((r) => setTimeout(r, CHECK_MS))
}
