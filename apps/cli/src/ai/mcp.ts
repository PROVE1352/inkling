import { classifyToolError, CliError, EXIT } from './errors'
import { sleep } from './files'
import { request, retryAfter } from './net'
import { expiring, markEnded, refresh } from './oauth'
import { LOGIN_HINT, resolveConnection } from './store'
import type { Connection, Resolved } from './store'

/**
 * The one way AI commands reach the server: `tools/call` at `/mcp` (docs/adr/2620-*). The server is
 * stateless, so a call is one request without a handshake. What it refuses, turns into a suggestion
 * or marks as member-written is therefore the same as for any other MCP client.
 */

export interface ToolImage {
  data: string
  mimeType: string
}

export interface ToolAnswer {
  text: string
  /** The text blocks one by one: JSON tools put a note in a second one. */
  blocks: string[]
  images: ToolImage[]
  /** `_meta`: what the server says to programs only. */
  meta?: Record<string, unknown>
}

export interface ListedTool {
  name: string
  description?: string
  inputSchema?: { properties?: Record<string, unknown>; required?: string[] }
  annotations?: Record<string, unknown>
}

interface RpcAnswer {
  result?: Record<string, unknown>
  error?: { code?: number; message?: string }
}

const MAX_WAIT_S = 300

export class Mcp {
  private conn: Connection
  /** Set for work of many calls: the request limit is waited out (and this told) instead of ending the command. */
  onLimit: ((seconds: number) => void) | null = null

  private constructor(
    readonly server: string,
    readonly source: Resolved['source'],
    conn: Connection,
  ) {
    this.conn = conn
  }

  static async open(serverFlag?: string): Promise<Mcp> {
    const r = await resolveConnection(serverFlag)
    return new Mcp(r.server, r.source, r.conn)
  }

  static with(server: string, conn: Connection): Mcp {
    return new Mcp(server, 'env', conn)
  }

  get name(): string | undefined {
    return this.conn.name
  }
  get kind(): Connection['kind'] {
    return this.conn.kind
  }

  private async post(method: string, params: unknown, timeoutMs?: number): Promise<Response> {
    return request(this.server, '/mcp', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.conn.access}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      timeoutMs,
    })
  }

  private async rpc(method: string, params: unknown, timeoutMs?: number): Promise<Record<string, unknown>> {
    const saved = this.source === 'saved'
    if (saved && expiring(this.conn)) this.conn = await refresh(this.server, this.conn)
    let res = await this.post(method, params, timeoutMs)
    if (res.status === 401 && saved && this.conn.kind === 'oauth' && this.conn.refresh) {
      // ran out early (a clock that is wrong), or another run renewed it a moment ago
      this.conn = await refresh(this.server, { ...this.conn, expiresAt: 0 })
      res = await this.post(method, params, timeoutMs)
    }
    if (res.status === 401) {
      if (saved) markEnded(this.server, this.conn, 'disconnected or expired')
      throw new CliError(EXIT.AUTH, `the server does not accept this connection (disconnected, expired, or for another server): ${LOGIN_HINT}`)
    }
    const raw = await res.text().catch(() => {
      throw new CliError(EXIT.NETWORK, `the connection to ${this.server} broke off`, undefined, true)
    })
    let body: (RpcAnswer & { error?: { code?: number | string; message?: string } }) | null = null
    try {
      body = JSON.parse(raw) as RpcAnswer
    } catch {
      // not JSON: a proxy page, or not an Inkling server
    }
    if (res.status === 429) {
      throw new CliError(EXIT.LIMIT, `too many requests to ${this.server}; nothing was done. Try again in ${retryAfter(res)} s`, 'RATE_LIMITED')
    }
    if (res.status === 404 || res.status === 405) throw new CliError(EXIT.NETWORK, `${this.server} has no /mcp; is this the address of an Inkling server?`)
    if (!res.ok || !body) {
      const message = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${res.status}`
      if (res.status >= 500 || res.ok) throw new CliError(EXIT.NETWORK, `${this.server} answered with an error: ${message}`, undefined, true)
      const code = typeof body?.error?.code === 'string' ? body.error.code : undefined
      throw new CliError(res.status === 413 ? EXIT.LIMIT : res.status === 403 ? EXIT.DENIED : EXIT.FAILED, message, code)
    }
    if (body.error) {
      const message = body.error.message ?? 'unknown error'
      throw new CliError(body.error.code === -32602 ? EXIT.USAGE : EXIT.FAILED, message, undefined, body.error.code === -32603)
    }
    return body.result ?? {}
  }

  /** Is the connection alive, and may it write? */
  async hello(): Promise<{ readOnly: boolean; version: string }> {
    const r = (await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'inklingctl', version: '1' } }, 20_000)) as {
      instructions?: string
      serverInfo?: { version?: string }
    }
    return { readOnly: /This connection is read-only/.test(r.instructions ?? ''), version: r.serverInfo?.version ?? '?' }
  }

  async tools(): Promise<ListedTool[]> {
    return ((await this.rpc('tools/list', {})) as { tools?: ListedTool[] }).tools ?? []
  }

  /** Run a tool. A refusal is thrown as a CliError whose message is the server's text, markers included. */
  async call(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolAnswer> {
    for (let waited = 0; ; ) {
      try {
        return await this.callOnce(name, args, timeoutMs)
      } catch (err) {
        // the server refuses before it does anything, so the same call can go again
        if (!this.onLimit || !(err instanceof CliError) || err.code !== 'RATE_LIMITED' || waited >= MAX_WAIT_S) throw err
        const s = Number(/in (\d+) s$/.exec(err.message)?.[1] ?? 15)
        this.onLimit(s)
        await sleep(s * 1000)
        waited += s
      }
    }
  }

  private async callOnce(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolAnswer> {
    const r = (await this.rpc('tools/call', { name, arguments: args }, timeoutMs)) as {
      content?: { type?: string; text?: string; data?: string; mimeType?: string }[]
      isError?: boolean
      _meta?: Record<string, unknown>
    }
    const blocks = (r.content ?? []).flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []))
    const images = (r.content ?? []).flatMap((c) => (c.type === 'image' && typeof c.data === 'string' ? [{ data: c.data, mimeType: c.mimeType ?? 'image/png' }] : []))
    const text = blocks.join('\n')
    if (r.isError) {
      const { exit, code } = classifyToolError(text)
      throw new CliError(exit, text.replace(/^Error: /, ''), code, /may or may not have been written/.test(text), r._meta)
    }
    return { text, blocks, images, meta: r._meta }
  }
}
