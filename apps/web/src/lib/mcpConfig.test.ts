// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// MCP connection settings per client (docs/adr/2020-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  MCP_CLIENTS,
  MCP_PROFILES,
  MCP_TOKEN_AUTH_ENABLED,
  TOKEN_PLACEHOLDER,
  buildMcpConfig,
  cursorInstallLink,
  isAgentConnectionToken,
  isPublicHost,
  mcpObstacle,
  mcpServerUrl,
  shellQuote,
} from './mcpConfig'

const origin = 'https://notes.example.com'
const secret = 'ink_agt_' + 'A'.repeat(43)

describe('mcpServerUrl', () => {
  it('full is the plain /mcp URL (the server default), core adds ?profile=core', () => {
    assert.equal(mcpServerUrl(origin, 'full'), 'https://notes.example.com/mcp')
    assert.equal(mcpServerUrl(origin, 'core'), 'https://notes.example.com/mcp?profile=core')
    assert.equal(mcpServerUrl('http://localhost:3001/', 'full'), 'http://localhost:3001/mcp')
  })
})

describe('buildMcpConfig', () => {
  it('Claude Code: one line adds and signs in; the core URL is quoted so zsh does not glob the ?', () => {
    assert.equal(
      buildMcpConfig({ client: 'claude-code', auth: 'oauth', profile: 'full', origin }).text,
      'claude mcp add --scope user --transport http inkling https://notes.example.com/mcp && claude mcp login inkling',
    )
    assert.equal(
      buildMcpConfig({ client: 'claude-code', auth: 'oauth', profile: 'core', origin }).text,
      "claude mcp add --scope user --transport http inkling 'https://notes.example.com/mcp?profile=core' && claude mcp login inkling",
    )
  })

  it('Claude Code on Windows: PowerShell 5.1 has no &&, and signs in only when adding worked', () => {
    const on = (auth) => buildMcpConfig({ client: 'claude-code', auth, profile: 'full', origin, shell: 'powershell', token: secret }).text
    assert.equal(on('oauth'), 'claude mcp add --scope user --transport http inkling https://notes.example.com/mcp; if ($?) { claude mcp login inkling }')
    assert.equal(on('token'), `claude mcp add --scope user --transport http inkling https://notes.example.com/mcp --header 'Authorization: Bearer ${secret}'`)
  })

  it('Codex: `codex mcp add` signs in by itself, so the same line on every system; a token comes from a variable, never in the line', () => {
    for (const shell of ['posix', 'powershell'] as const)
      assert.equal(buildMcpConfig({ client: 'codex', auth: 'oauth', profile: 'full', origin, shell }).text, 'codex mcp add inkling --url https://notes.example.com/mcp')
    const t = buildMcpConfig({ client: 'codex', auth: 'token', profile: 'full', origin, token: secret })
    assert.equal(t.text, 'codex mcp add inkling --url https://notes.example.com/mcp --bearer-token-env-var INKLING_TOKEN')
    assert.equal(t.usesPlaceholder, false)
  })

  it('ChatGPT: the address', () => {
    const r = buildMcpConfig({ client: 'chatgpt', auth: 'oauth', profile: 'full', origin })
    assert.deepEqual([r.kind, r.text, r.headerValue], ['url', 'https://notes.example.com/mcp', undefined])
  })

  it('the Cursor link carries the entry of its file', () => {
    const u = new URL(cursorInstallLink(origin))
    assert.equal(u.protocol, 'cursor:')
    assert.equal(u.searchParams.get('name'), 'inkling')
    assert.deepEqual(JSON.parse(atob(u.searchParams.get('config'))), { url: 'https://notes.example.com/mcp' })
  })

  it('Claude Code with a token: --header with the placeholder, or the token just created', () => {
    const ph = buildMcpConfig({ client: 'claude-code', auth: 'token', profile: 'full', origin })
    assert.equal(ph.text, `claude mcp add --scope user --transport http inkling https://notes.example.com/mcp --header 'Authorization: Bearer ${TOKEN_PLACEHOLDER}'`)
    assert.equal(ph.usesPlaceholder, true)
    const filled = buildMcpConfig({ client: 'claude-code', auth: 'token', profile: 'full', origin, token: secret })
    assert.match(filled.text, new RegExp(`--header 'Authorization: Bearer ${secret}'$`))
    assert.equal(filled.usesPlaceholder, false)
  })

  it('claude.ai / Claude Desktop: the URL; with a token, the request header value carries "Bearer "', () => {
    const o = buildMcpConfig({ client: 'claude-ai', auth: 'oauth', profile: 'core', origin })
    assert.equal(o.kind, 'url')
    assert.equal(o.text, 'https://notes.example.com/mcp?profile=core')
    assert.equal(o.headerValue, undefined)
    const t = buildMcpConfig({ client: 'claude-ai', auth: 'token', profile: 'full', origin, token: secret })
    assert.equal(t.text, 'https://notes.example.com/mcp')
    assert.equal(t.headerValue, `Bearer ${secret}`)
    assert.equal(t.usesPlaceholder, false)
    const p = buildMcpConfig({ client: 'claude-ai', auth: 'token', profile: 'full', origin })
    assert.equal(p.headerValue, `Bearer ${TOKEN_PLACEHOLDER}`)
    assert.equal(p.usesPlaceholder, true)
  })

  it('Cursor: mcpServers.inkling.url, headers only with a token', () => {
    const o = JSON.parse(buildMcpConfig({ client: 'cursor', auth: 'oauth', profile: 'full', origin }).text)
    assert.deepEqual(o, { mcpServers: { inkling: { url: 'https://notes.example.com/mcp' } } })
    const t = JSON.parse(buildMcpConfig({ client: 'cursor', auth: 'token', profile: 'full', origin, token: secret }).text)
    assert.deepEqual(t.mcpServers.inkling.headers, { Authorization: `Bearer ${secret}` })
  })

  it('VS Code: servers.inkling with type http; the token goes through an input prompt, never into the file', () => {
    const o = JSON.parse(buildMcpConfig({ client: 'vscode', auth: 'oauth', profile: 'full', origin }).text)
    assert.deepEqual(o, { servers: { inkling: { type: 'http', url: 'https://notes.example.com/mcp' } } })
    const r = buildMcpConfig({ client: 'vscode', auth: 'token', profile: 'full', origin, token: secret })
    const t = JSON.parse(r.text)
    assert.equal(t.servers.inkling.headers.Authorization, 'Bearer ${input:inkling-token}')
    assert.equal(t.inputs[0].id, 'inkling-token')
    assert.equal(t.inputs[0].password, true)
    assert.doesNotMatch(r.text, /ink_agt_/)
    assert.equal(r.usesPlaceholder, false)
  })

  it('no Windsurf: its documented format could not be confirmed (docs/adr/2020-*)', () => {
    assert.equal(MCP_CLIENTS.includes('windsurf'), false)
  })

  it('generic: mcpServers with type http and url', () => {
    const o = JSON.parse(buildMcpConfig({ client: 'generic', auth: 'oauth', profile: 'full', origin }).text)
    assert.deepEqual(o, { mcpServers: { inkling: { type: 'http', url: 'https://notes.example.com/mcp' } } })
  })

  it('every combination: OAuth never mentions a token; the URL always carries the profile', () => {
    for (const client of MCP_CLIENTS)
      for (const profile of MCP_PROFILES)
        for (const auth of ['oauth', 'token'] as const) {
          const r = buildMcpConfig({ client, auth, profile, origin, token: secret })
          assert.ok(r.text.length > 0)
          if (auth === 'oauth') {
            assert.doesNotMatch(r.text, /Authorization|ink_pat_|ink_agt_|<YOUR/)
            assert.equal(r.headerValue, undefined)
          }
          assert.equal(r.text.includes('profile=core'), profile === 'core', `${client} ${profile}`)
        }
  })
})

describe('what cannot connect to this address', () => {
  const all = (o) => Object.fromEntries(MCP_CLIENTS.map((c) => [c, mcpObstacle(c, o)]).filter(([, v]) => v))
  it('a public https address: everything', () => assert.deepEqual(all(origin), {}))
  it('this computer: not the apps that connect from their own servers', () => {
    for (const o of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) assert.deepEqual(all(o), { 'claude-ai': 'internet', chatgpt: 'internet' }, o)
  })
  it('http elsewhere on the network: nor Claude Code, which sends no sign-in over http', () => {
    assert.deepEqual(all('http://192.168.0.7:3000'), { 'claude-code': 'https', 'claude-ai': 'internet', chatgpt: 'internet' })
  })
  it('public without https, and https on another port', () => {
    assert.deepEqual(all('http://notes.example.com'), { 'claude-code': 'https', 'claude-ai': 'https', chatgpt: 'https' })
    assert.deepEqual(all('https://notes.example.com:8443'), { 'claude-ai': 'port' })
  })
  it('names and addresses of a network', () => {
    for (const h of ['localhost', 'nas', 'nas.local', 'x.lan', 'x.internal', 'x.home.arpa', '10.0.0.1', '172.20.1.1', '192.168.1.1', '169.254.1.1', '100.100.1.1', '[::1]', '[fd00::1]', '[fe80::1]']) assert.equal(isPublicHost(h), false, h)
    for (const h of ['notes.example.com', 'localhost.example.com', '8.8.8.8', '172.32.0.1', '100.128.0.1', '[2001:db8::1]']) assert.equal(isPublicHost(h), true, h)
  })
})

describe('token sign-in uses agent connection tokens only (docs/adr/2060-*)', () => {
  it('is on, and its placeholder names an agent connection token', () => {
    assert.equal(MCP_TOKEN_AUTH_ENABLED, true)
    assert.match(TOKEN_PLACEHOLDER, /AGENT_TOKEN/)
  })

  it('never fills in a personal API token (401 at /mcp): the placeholder stays', () => {
    const pat = 'ink_pat_' + 'P'.repeat(43)
    for (const client of MCP_CLIENTS) {
      const r = buildMcpConfig({ client, auth: 'token', profile: 'full', origin, token: pat })
      assert.doesNotMatch(r.text + (r.headerValue ?? ''), /ink_pat_/, client)
    }
    assert.equal(isAgentConnectionToken(pat), false)
    assert.equal(isAgentConnectionToken(secret), true)
    assert.equal(isAgentConnectionToken(null), false)
  })
})

describe('shellQuote', () => {
  it('leaves plain words alone and single-quotes the rest', () => {
    assert.equal(shellQuote('https://a.example/mcp'), 'https://a.example/mcp')
    assert.equal(shellQuote('a b'), "'a b'")
    assert.equal(shellQuote("it's"), `'it'\\''s'`)
  })
})
