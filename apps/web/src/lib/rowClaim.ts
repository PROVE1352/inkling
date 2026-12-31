import { useSyncExternalStore } from 'react'
import type { RowClaimDTO } from '@inkling/shared'

// Who is at work on a database row, in words (docs/adr/3100-*).

/** "TASK-12 · 2" for a worker of a task the server knows, else what the worker calls itself. */
export function workerName(agent: string | undefined, run: boolean | undefined): string {
  if (!agent) return ''
  if (!run) return agent
  const [task, ...rest] = agent.split('/')
  const worker = rest.join('/').trim()
  return worker ? `${task.trim()} · ${worker}` : task.trim()
}

/** A claim runs out without a write, so the reader's clock decides, not the last answer of the server. */
export function claimLeft(c: Pick<RowClaimDTO, 'ended' | 'expiresAt'>, now: number): { ended: boolean; minutes: number } {
  const ms = Date.parse(c.expiresAt) - now
  return { ended: c.ended || ms <= 0, minutes: Math.max(1, Math.round(ms / 60_000)) }
}

// one clock for every mark on the screen, however many rows there are
const STEP = 20_000
const listeners = new Set<() => void>()
let timer = 0
function subscribe(cb: () => void) {
  listeners.add(cb)
  if (listeners.size === 1) timer = window.setInterval(() => listeners.forEach((l) => l()), STEP)
  return () => {
    listeners.delete(cb)
    if (!listeners.size) window.clearInterval(timer)
  }
}
const tick = () => Math.floor(Date.now() / STEP) * STEP
export const useClaimClock = () => useSyncExternalStore(subscribe, tick, tick)
