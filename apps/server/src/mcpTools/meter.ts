import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { connectionKeyOf, runMetered } from '../connectionUsage'
import { estimateTokens } from '../context/tokens'
import { z } from 'zod'
import { MAX_WORKER_CHARS, resolveWorker } from '../agentRun'
import { connectionKey } from '../leases'
import { runAsRowCall } from '../rowHistory/call'
import { withChanges } from './changedSince'
import type { ToolCtx } from './core'

/**
 * Per-connection usage of MCP tools (docs/adr/1552-*): every tool registered on `server` after this
 * call runs inside a usage frame of the connection (ctx.user.grantId). Counted per call: the
 * returned text as estimated tokens (images and other blocks count 0), isError as an error,
 * latency minus any changes_since wait, find_context cache hits. Nothing of the arguments or the
 * text is kept. A connection without a grant (tests, internal use) is not metered.
 */
export function meterTools(server: McpServer, ctx: ToolCtx): void {
  const key = connectionKeyOf(ctx.user)
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown
  ;(server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, cb: unknown) => {
    const handler = cb as (...a: unknown[]) => Promise<CallToolResult>
    // one tool call = one undoable call in the row history, whatever routes it uses (docs/adr/2821-*)
    const asCall = async (...args: unknown[]) => {
      const as = (args[0] as { as?: unknown } | undefined)?.as
      const worker = await resolveWorker(as, ctx.user, connectionKey(ctx.user) || null)
      return runAsRowCall({ source: 'mcp', ...worker, ...(typeof as === 'string' ? { as } : {}) }, async () => withChanges(ctx, name, await handler(...args)))
    }
    return register(name, withWorkerArg(name, config), key ? (...args: unknown[]) => runMetered(key, () => asCall(...args), measure) : asCall)
  }
}

/** Writing tools that take the name of the worker (docs/adr/3081-*). Told in full once; every byte here is sent with each session. */
const WORKER_ARG = new Map<unknown, string | null>([
  ['claim_section', 'Your worker name when subagents share this connection, on every write: "TASK-12/2" (your task / worker)'],
  ['update_page', 'For a rule: its goal\'s row id, or "no goal"'],
  ...['release_section', 'update_row', 'create_rows', 'patch_section', 'patch_sections', 'create_page', 'restore_version', 'rename_page', 'move_page', 'trash_page'].map((n): [string, null] => [n, null]),
])

function withWorkerArg(name: unknown, config: unknown): unknown {
  if (!WORKER_ARG.has(name)) return config
  const about = WORKER_ARG.get(name)
  const as = z.string().trim().max(MAX_WORKER_CHARS).optional()
  const c = config as { inputSchema: Record<string, unknown> }
  return { ...c, inputSchema: { ...c.inputSchema, as: about ? as.describe(about) : as } }
}

function measure(r: CallToolResult): { tokens: number; error: boolean } {
  let tokens = 0
  for (const c of r.content ?? []) if (c.type === 'text') tokens += estimateTokens(c.text)
  return { tokens, error: r.isError === true }
}
