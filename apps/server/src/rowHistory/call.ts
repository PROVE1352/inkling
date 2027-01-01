import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { RowHistorySource } from '@inkling/shared'
import { looksLike, plainLine } from '../notify/plainText'

/**
 * Which call a row write belongs to (docs/adr/2821-*). An MCP tool call runs in one of these scopes, so
 * every REST route it reaches through app.inject writes the same call id; an automation run and an undo
 * open their own. A plain HTTP request has none and is a call by itself.
 */
export interface RowCall {
  id: string
  /** When it began: what a tool has read since then may miss what was written since then (docs/adr/3161-*). */
  began: number
  source: RowHistorySource
  /** Set while an undo writes: the call it undoes. */
  undoOf?: string
  /**
   * Which run or worker inside the connection made it (docs/adr/2821-*). The caller's own word: shown as a label, never
   * used to decide who may read, write or undo.
   */
  agent?: string | null
  /** The task the label names, when this connection made it: `<workspace id>/<page id>` (agentRun.ts, runIn). */
  run?: string | null
  /** `as` of the tool call, as the caller wrote it. */
  as?: string
}

/** Longest label kept, in characters. */
export const MAX_AGENT_CHARS = 80

/** A label as stored: one line without characters that are not seen, cut to MAX_AGENT_CHARS; null when nothing is left to see. */
export function agentLabel(v: string | null | undefined): string | null {
  if (!v) return null
  const line = plainLine(v)
  if (!looksLike(line)) return null
  return Array.from(line).slice(0, MAX_AGENT_CHARS).join('').trimEnd() || null
}

const calls = new AsyncLocalStorage<RowCall>()

/** Runs `fn` as one call. Always a new one: work a call kicked off elsewhere (the outbox) is not part of it. */
export function runAsRowCall<T>(call: Omit<RowCall, 'id' | 'began'> & { id?: string }, fn: () => T): T {
  return calls.run({ ...call, id: call.id ?? randomUUID(), began: Date.now(), agent: agentLabel(call.agent) }, fn)
}

/** The worker of the call that runs, for what is written under its name; empty when it gave none. */
export function currentWorker(): { agent?: string; run?: string } {
  const c = calls.getStore()
  return c?.agent ? { agent: c.agent, ...(c.run ? { run: c.run } : {}) } : {}
}

/** What the running tool call was given as `as`. */
export const currentAs = (): string | undefined => calls.getStore()?.as

/** The task's page id for something written in this workspace. A task of another workspace stands for nothing here. */
export function runIn(run: string | null | undefined, workspaceId: string): string | null {
  const [ws, id] = run?.split('/') ?? []
  return id && ws === workspaceId ? id : null
}

export function currentRowCall(): RowCall | null {
  return calls.getStore() ?? null
}
