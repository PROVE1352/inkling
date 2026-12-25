import { DEFAULT_SERVER, loadConfig } from '../config'
import { CliError, EXIT, usage } from './errors'
import { homeFile, readJson, writePrivate } from './files'

/** Agent connection tokens (Settings › Connections) start with this. */
export const AGENT_TOKEN_PREFIX = 'ink_agt_'
export const PERSONAL_TOKEN_PREFIX = 'ink_pat_'

/** One AI connection. It is stored under its server's address and only ever sent there. */
export interface Connection {
  kind: 'oauth' | 'token'
  access: string
  /** oauth: replaces `access` when it runs out; new on every use */
  refresh?: string
  /** oauth: when `access` runs out (ms) */
  expiresAt?: number
  clientId?: string
  /** The name edits are shown with ("via …"), when known. */
  name?: string
  /** Why the server refused it for good. Kept so later runs stop here instead of asking again. */
  ended?: string
}

interface AgentFile {
  version: 1
  /** The server commands use without --server. */
  server: string
  connections: Record<string, Connection>
}

export const agentFile = () => homeFile('agent.json')

export function readAgentFile(): AgentFile | null {
  const f = readJson<AgentFile>(agentFile())
  return f && typeof f.server === 'string' && f.connections && typeof f.connections === 'object' ? f : null
}

export function saveConnection(server: string, c: Connection, makeDefault = false): void {
  const f = readAgentFile() ?? { version: 1 as const, server, connections: {} }
  f.connections[server] = c
  if (makeDefault) f.server = server
  writePrivate(agentFile(), JSON.stringify(f, null, 2) + '\n')
}

/** One spelling per server, so a credential saved for it is found again and never sent elsewhere. */
export function normalizeServer(raw: string): string {
  const s = raw.trim()
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `${/^(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(s) ? 'http' : 'https'}://${s}`)
  } catch {
    throw usage(`"${s}" is not a server address; use something like https://notes.example.com`)
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw usage('the server address must start with https:// or http://')
  if (u.username || u.password) throw usage('the server address must not contain a user name or password')
  return (u.origin + u.pathname).replace(/\/+$/, '').replace(/\/mcp$/, '')
}

export const isLoopback = (server: string) => /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(server).hostname)

/** --server, INKLING_SERVER, the AI connection's server, then the one in ~/.inkling.json. */
export async function pickServer(flag: string | undefined): Promise<string | null> {
  const said = flag ?? process.env.INKLING_SERVER?.trim()
  if (said) return normalizeServer(said)
  const f = readAgentFile()
  if (f) return f.server
  const person = await loadConfig()
  return person.server && person.server !== DEFAULT_SERVER ? normalizeServer(person.server) : null
}

export type EnvToken = { kind: 'agent' | 'person'; token: string }

/** What INKLING_TOKEN holds; it wins over everything saved. */
export function envToken(): EnvToken | null {
  const t = process.env.INKLING_TOKEN?.trim()
  if (!t) return null
  return { kind: t.startsWith(AGENT_TOKEN_PREFIX) ? 'agent' : 'person', token: t }
}

const LOGIN_HINT = 'run `inklingctl login` (browser), or pass an agent connection token (ink_agt_…, Settings › Connections) in INKLING_TOKEN'

export interface Resolved {
  server: string
  conn: Connection
  source: 'env' | 'saved'
}

/**
 * The AI connection a command acts with. A person's API token or session is refused, not used: with
 * it the workspace's review rules, agent locks and the "via" label would not apply (docs/adr/2620-*).
 */
export async function resolveConnection(serverFlag: string | undefined): Promise<Resolved> {
  const env = envToken()
  const server = await pickServer(serverFlag)
  if (env?.kind === 'person') {
    throw new CliError(EXIT.AUTH, `INKLING_TOKEN is a person's API token; AI commands do not use it, because review rules would not apply. Unset it and ${LOGIN_HINT}`)
  }
  if (env) {
    if (!server) throw usage('INKLING_TOKEN is set but not which server it is for: set INKLING_SERVER or pass --server')
    return { server, source: 'env', conn: { kind: 'token', access: env.token } }
  }
  const conn = server ? readAgentFile()?.connections[server] : undefined
  if (!server || !conn) {
    const person = await loadConfig()
    const has = person.token || person.cookie
    throw new CliError(
      EXIT.AUTH,
      `no AI connection${server ? ` for ${server}` : ''}${has ? "; the saved person's login is not used for AI commands, because review rules would not apply" : ''}: ${LOGIN_HINT}`,
    )
  }
  if (conn.ended) throw new CliError(EXIT.AUTH, `this connection has ended (${conn.ended}): ${LOGIN_HINT}`)
  return { server, conn, source: 'saved' }
}

export { LOGIN_HINT }
