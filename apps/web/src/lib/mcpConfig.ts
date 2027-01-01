// MCP connection settings per client (docs/adr/2020-*). Pure functions: the Connections page renders what
// these return, and mcpConfig.test.ts checks every client × auth × profile combination.
//
// Every format below comes from the client's own documentation; the ADR lists the page and the date it was
// checked. A client whose format could not be confirmed is not listed (Windsurf: its MCP page now redirects to
// another product's docs): the generic JSON covers it.

import { AGENT_TOKEN_PREFIX } from '@inkling/shared'

export const MCP_CLIENTS = ['claude-code', 'codex', 'claude-ai', 'chatgpt', 'cursor', 'vscode', 'generic'] as const
export type McpClient = (typeof MCP_CLIENTS)[number]

export const MCP_PROFILES = ['full', 'core'] as const
export type McpProfile = (typeof MCP_PROFILES)[number]

export type McpAuth = 'oauth' | 'token'

/**
 * Token sign-in at /mcp with an agent connection token (`ink_agt_`, docs/adr/2060-*): a credential made on the
 * Connections screen that the server treats exactly like an OAuth connection (an agent, with the name given as
 * its "via" label). Personal API tokens (`ink_pat_`) stay 401 at /mcp (docs/adr/1201-*), so the generator never
 * fills one in: the token it fills is the agent connection token just made on the same screen.
 */
export const MCP_TOKEN_AUTH_ENABLED = true

/** Shown in place of the token until an agent connection token was just made on this screen. */
export const TOKEN_PLACEHOLDER = '<YOUR_INKLING_AGENT_TOKEN>'

/** Only an agent connection token may be filled in (a personal API token would be refused at /mcp). */
export function isAgentConnectionToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && token.startsWith(AGENT_TOKEN_PREFIX)
}

/** Server name used in every config (the key the client lists the server under). */
export const SERVER_NAME = 'inkling'

/** `<origin>/mcp`, plus `?profile=core` for the core profile. Full is the server's default and adds nothing. */
export function mcpServerUrl(origin: string, profile: McpProfile): string {
  const base = `${origin.replace(/\/+$/, '')}/mcp`
  return profile === 'core' ? `${base}?profile=core` : base
}

export interface McpConfigInput {
  client: McpClient
  auth: McpAuth
  profile: McpProfile
  origin: string
  /** An agent connection token made on this screen a moment ago; anything else (null, a personal API token) prints the placeholder. */
  token?: string | null
  /** Where a command is pasted; `posix` when left out (macOS, Linux, WSL). */
  shell?: McpShell
}

export type McpShell = 'posix' | 'powershell'
/** Codex reads the token from this variable: its `mcp add` takes no header. */
export const CODEX_TOKEN_ENV = 'INKLING_TOKEN'

export interface McpConfigOutput {
  /** What `text` is: a shell command, a JSON file body, or a URL to paste into the client's form. */
  kind: 'command' | 'json' | 'url'
  /** What to copy. */
  text: string
  /** Where it goes: file paths (one per line) or the client's menu path. Not translated: paths and menu names. */
  where: string[]
  /** claude.ai / Claude Desktop with a token: the value for the `authorization` request header. */
  headerValue?: string
  /** The token in `text` is the placeholder (the person has to replace it). */
  usesPlaceholder: boolean
}

const bearer = (token: string) => `Bearer ${token}`

export function buildMcpConfig(input: McpConfigInput): McpConfigOutput {
  const url = mcpServerUrl(input.origin, input.profile)
  const useToken = input.auth === 'token'
  const token = isAgentConnectionToken(input.token) ? input.token : TOKEN_PLACEHOLDER
  const usesPlaceholder = useToken && token === TOKEN_PLACEHOLDER
  const out = (kind: McpConfigOutput['kind'], text: string, where: string[]): McpConfigOutput => ({
    kind,
    text,
    where,
    usesPlaceholder: kind !== 'url' && usesPlaceholder,
  })
  const json = (v: unknown) => JSON.stringify(v, null, 2)

  switch (input.client) {
    case 'claude-code': {
      const header = useToken ? ` --header ${shellQuote(`Authorization: ${bearer(token)}`)}` : ''
      const add = `claude mcp add --scope user --transport http ${SERVER_NAME} ${shellQuote(url)}${header}`
      if (useToken) return out('command', add, [])
      // added and signed in with one paste (docs/adr/3270-*)
      return out('command', input.shell === 'powershell' ? `${add}; if ($?) { ${CLAUDE_LOGIN} }` : `${add} && ${CLAUDE_LOGIN}`, [])
    }
    case 'codex': {
      // `codex mcp add` opens the sign-in by itself when the server offers one
      const env = useToken ? ` --bearer-token-env-var ${CODEX_TOKEN_ENV}` : ''
      return { ...out('command', `codex mcp add ${SERVER_NAME} --url ${shellQuote(url)}${env}`, []), usesPlaceholder: false }
    }
    case 'chatgpt':
      // ChatGPT signs in; it has no place for a fixed credential
      return out('url', url, ['chatgpt.com/plugins › + › Add custom MCP server'])
    case 'claude-ai':
      // The connector dialog takes the URL; a fixed credential goes under Request headers ("No sign-in"). Claude
      // sends the value exactly as entered, so it carries the "Bearer " itself.
      return {
        ...out('url', url, ['Customize › Connectors › + Add › Add custom connector']),
        ...(useToken ? { headerValue: bearer(token), usesPlaceholder } : {}),
        // Header authentication in that dialog is in beta for some organizations only (docs/adr/2020-*).
      }
    case 'cursor':
      return out(
        'json',
        json({ mcpServers: { [SERVER_NAME]: { url, ...(useToken ? { headers: { Authorization: bearer(token) } } : {}) } } }),
        ['.cursor/mcp.json', '~/.cursor/mcp.json'],
      )
    case 'vscode': {
      // VS Code asks for the token once and keeps it in its secret storage (`inputs`), so the file never holds
      // it; a token created here is still shown separately for pasting into that prompt.
      const server = { type: 'http', url, ...(useToken ? { headers: { Authorization: 'Bearer ${input:inkling-token}' } } : {}) }
      const body = useToken
        ? {
            inputs: [{ type: 'promptString', id: 'inkling-token', description: 'Inkling agent connection token', password: true }],
            servers: { [SERVER_NAME]: server },
          }
        : { servers: { [SERVER_NAME]: server } }
      return { ...out('json', json(body), ['.vscode/mcp.json']), usesPlaceholder: false }
    }
    case 'generic':
      return out(
        'json',
        json({
          mcpServers: {
            [SERVER_NAME]: { type: 'http', url, ...(useToken ? { headers: { Authorization: bearer(token) } } : {}) },
          },
        }),
        [],
      )
  }
}

/** Signs in from the terminal (Claude Code 2.1.186 and later); before that, /mcp inside Claude Code. */
export const CLAUDE_LOGIN = `claude mcp login ${SERVER_NAME}`

/** The link that adds the server to Cursor (cursor.com/docs/context/mcp/install-links): the same entry as in the file. */
export function cursorInstallLink(origin: string): string {
  const file = JSON.parse(buildMcpConfig({ client: 'cursor', auth: 'oauth', profile: 'full', origin }).text) as { mcpServers: Record<string, unknown> }
  const entry = encodeURIComponent(btoa(JSON.stringify(file.mcpServers[SERVER_NAME])))
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${entry}`
}

/** Why an app cannot sign in to this address: it needs https, or an address that opens from the internet, or the usual port. */
export type McpObstacle = 'https' | 'internet' | 'port'

/**
 * Known from the address alone, before anything is tried. Claude and ChatGPT connect from their own servers; Claude takes port 443
 * only; Claude Code sends its sign-in over http to this computer and nowhere else. The sources are in docs/adr/3270-*.
 */
export function mcpObstacle(client: McpClient, origin: string): McpObstacle | null {
  const u = new URL(origin)
  if (client === 'claude-ai' || client === 'chatgpt') {
    if (!isPublicHost(u.hostname)) return 'internet'
    if (u.protocol !== 'https:') return 'https'
    return client === 'claude-ai' && u.port !== '' ? 'port' : null
  }
  if (client === 'claude-code') return u.protocol === 'https:' || isThisComputer(u.hostname) ? null : 'https'
  return null
}

const isThisComputer = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '127.0.0.1'

/** False for names and addresses that only exist inside a network. A public name behind a VPN cannot be told from here. */
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase()
  if (h.startsWith('[')) return !/^\[(::1?\]|f[cd]|fe[89ab])/.test(h)
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h)
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])]
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168))
  }
  return h.includes('.') && !/\.(localhost|local|lan|home|internal|test|home\.arpa)$/.test(h)
}

/** Single-quote for POSIX shells when needed (a URL with `?` would otherwise be a glob in zsh); PowerShell takes the same quotes. */
export function shellQuote(s: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s)) return s
  return `'${s.replace(/'/g, `'\\''`)}'`
}
