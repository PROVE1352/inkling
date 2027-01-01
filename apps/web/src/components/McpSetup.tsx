import { useState, type ReactNode } from 'react'
import { useT, type TKey } from '../i18n'
import { isWindows } from '../lib/platform'
import { mcpOptionsOpen } from '../onboarding/firstSteps'
import {
  MCP_CLIENTS,
  MCP_PROFILES,
  MCP_TOKEN_AUTH_ENABLED,
  buildMcpConfig,
  isAgentConnectionToken,
  mcpServerUrl,
  type McpAuth,
  type McpClient,
  type McpProfile,
} from '../lib/mcpConfig'
import { Button } from './ui/Button'
import { Choice, Field, SelectInput } from './ui/Field'

// Connection settings generator on /settings/connections (docs/adr/2020-*). Pick the client, the tool profile
// and how it signs in; the box shows what to paste. Token sign-in uses an agent connection token (docs/adr/2060-*),
// never a personal API token (401 at /mcp). A token appears in it only while the one just made on this screen is
// still shown (the parent holds it in React state, never in storage or the URL).
// The app picker comes first with its command right below it; the tool set and sign-in method, usually left at
// their defaults, sit in an "Other options" fold. Around them: what connecting gives, a first question to ask and
// where a working connection shows up.

const CLIENT_LABEL: Record<McpClient, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'claude-ai': 'Claude Desktop · claude.ai',
  chatgpt: 'ChatGPT',
  cursor: 'Cursor',
  vscode: 'VS Code',
  generic: '',
}
const CLIENT_STEPS: Record<McpClient, TKey> = {
  'claude-code': 'mcpSetup.steps.claudeCode',
  codex: 'mcpSetup.steps.codex',
  'claude-ai': 'connections.claudeAiHint',
  chatgpt: 'mcpSetup.steps.chatgpt',
  cursor: 'mcpSetup.steps.cursor',
  vscode: 'mcpSetup.steps.vscode',
  generic: 'mcpSetup.steps.generic',
}
/** With a token the command does not sign in. */
const TOKEN_STEPS: Partial<Record<McpClient, TKey>> = { 'claude-code': 'mcpSetup.steps.claudeCodeToken', codex: 'mcpSetup.steps.codexToken' }
const PROFILE_LABEL: Record<McpProfile, { name: TKey; hint?: TKey }> = {
  full: { name: 'mcpSetup.profileFull' },
  core: { name: 'mcpSetup.profileCore', hint: 'mcpSetup.profileCoreHint' },
}

export function McpSetup({
  origin,
  secret,
  tokenAuthEnabled = MCP_TOKEN_AUTH_ENABLED,
  initial,
  connected,
  windows = isWindows,
}: {
  origin: string
  /** The agent connection token made on this screen a moment ago, while it is still shown; else null. */
  secret: string | null
  tokenAuthEnabled?: boolean
  /** Initial choices (tests). */
  initial?: { client?: McpClient; profile?: McpProfile; auth?: McpAuth }
  /**
   * Shown under the steps once the person's agent has connected while this screen was open (the same
   * line the app shows as a toast, docs/adr/2390-*). Copying no longer ticks anything.
   */
  connected?: ReactNode
  /** Commands for PowerShell (tests). */
  windows?: boolean
}) {
  const t = useT()
  const [client, setClient] = useState<McpClient>(initial?.client ?? 'claude-code')
  const [profile, setProfile] = useState<McpProfile>(initial?.profile ?? 'full')
  const [authChoice, setAuth] = useState<McpAuth>(initial?.auth ?? (isAgentConnectionToken(secret) ? 'token' : 'oauth'))
  // A token was just made on this screen: show the settings that use it (the person can switch back to sign-in).
  const [seenSecret, setSeenSecret] = useState(secret)
  // the fold with the tool set and sign-in method: open from the start only when a choice there is not the
  // default; afterwards the person opens and closes it (a token made here opens it again)
  const [optionsOpen, setOptionsOpen] = useState(() =>
    mcpOptionsOpen(profile, tokenAuthEnabled ? authChoice : 'oauth'),
  )
  if (secret !== seenSecret) {
    setSeenSecret(secret)
    if (isAgentConnectionToken(secret)) {
      setAuth('token')
      if (tokenAuthEnabled) setOptionsOpen(true)
    }
  }
  const [copied, setCopied] = useState<'config' | 'url' | 'header' | null>(null)
  // ChatGPT has no place for a token
  const tokens = tokenAuthEnabled && client !== 'chatgpt'
  const auth: McpAuth = tokens ? authChoice : 'oauth'
  // only an agent connection token is ever filled in (buildMcpConfig checks the prefix too)
  const token = isAgentConnectionToken(secret) ? secret : null
  const config = buildMcpConfig({ client, auth, profile, origin, token, shell: windows ? 'powershell' : 'posix' })
  const url = mcpServerUrl(origin, profile)
  const isLocalHttp = /^http:\/\//.test(origin)

  const copy = async (text: string, which: 'config' | 'url' | 'header') => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setTimeout(() => setCopied(null), 1500)
    } catch {
      // No clipboard permission: the text is selectable
    }
  }
  const clientLabel = (c: McpClient) => (c === 'generic' ? t('mcpSetup.clientGeneric') : CLIENT_LABEL[c])

  return (
    <section className="min-w-0" data-testid="mcp-setup">
      <h2 className="mb-1.5 px-4 text-xs font-medium text-sub">{t('mcpSetup.title')}</h2>
      <div className="nd-panel flex min-w-0 flex-col gap-4 p-4!">
      <div className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs font-medium text-sub">{t('connections.serverUrl')}</span>
        <div className="flex min-w-0 items-center gap-2">
          <code className="nd-code flex-1 truncate" data-testid="mcp-url">
            {url}
          </code>
          <Button size="sm" onClick={() => copy(url, 'url')}>
            {copied === 'url' ? t('common.copied') : t('common.copy')}
            </Button>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5" data-onboarding="mcp-app">
        <Field label={t('mcpSetup.client')}>
          <SelectInput value={client} onChange={(e) => setClient(e.target.value as McpClient)} data-testid="mcp-client">
            {MCP_CLIENTS.map((c) => (
              <option key={c} value={c}>
                {clientLabel(c)}
              </option>
            ))}
          </SelectInput>
        </Field>
        <p className="text-xs leading-relaxed text-sub" data-testid="mcp-steps">
          {t((auth === 'token' && TOKEN_STEPS[client]) || (windows && client === 'claude-code' && 'mcpSetup.steps.claudeCodeWindows') || CLIENT_STEPS[client])}
        </p>
        {config.where.length > 0 && (
          <ul className="flex min-w-0 flex-col gap-0.5" data-testid="mcp-where">
            {config.where.map((w) => (
              <li key={w} className="min-w-0 break-all font-mono text-xs text-ink">
                {w}
              </li>
            ))}
          </ul>
        )}
        {/* the button sits beside the box, never over the command; long lines wrap inside it */}
        <div className="flex min-w-0 items-start gap-2">
          <pre
            className="nd-code max-h-64 flex-1 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]"
            data-testid="mcp-config"
          >
            {config.text}
          </pre>
          <Button size="sm" onClick={() => copy(config.text, 'config')}>
            {copied === 'config' ? t('common.copied') : t('common.copy')}
            </Button>
        </div>
        {config.headerValue !== undefined && (
          <div className="flex min-w-0 flex-col gap-1" data-testid="mcp-header">
            <p className="text-xs leading-relaxed text-sub">{t('mcpSetup.claudeAiHeader')}</p>
            <div className="flex min-w-0 items-center gap-2">
              <code className="nd-code shrink-0">authorization</code>
              <code className="nd-code flex-1 break-all">{config.headerValue}</code>
              <Button size="sm" onClick={() => copy(config.headerValue ?? '', 'header')}>
                {copied === 'header' ? t('common.copied') : t('common.copy')}
                </Button>
            </div>
          </div>
        )}
        {auth === 'token' && (
          <p className="text-xs leading-relaxed text-sub" data-testid="mcp-token-note">
            {client === 'vscode' ? t('mcpSetup.vscodeInput') : client === 'codex' ? t('mcpSetup.codexEnv') : token ? t('mcpSetup.tokenFilled') : t('mcpSetup.tokenPlaceholder')}{' '}
            {!token && (
              <a href="#agent-tokens" className="text-accent hover:underline">
                {t('mcpSetup.tokenCreate')}
              </a>
            )}
          </p>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1 text-xs leading-relaxed text-sub">
        <p data-testid="mcp-verify">
          {auth === 'token'
            ? t('mcpSetup.verifyToken', { tokens: t('agentTokens.title') })
            : t('mcpSetup.verifyOauth', { apps: t('connections.apps') })}
        </p>
        {connected && (
          <p className="text-ink" role="status" data-testid="mcp-connected">
            {connected}
          </p>
        )}
      </div>

      <details
        className="text-xs text-sub"
        open={optionsOpen}
        onToggle={(e) => setOptionsOpen(e.currentTarget.open)}
        data-testid="mcp-options"
      >
        <summary className="nd-tap relative cursor-pointer py-1 text-sm text-ink">{t('mcpSetup.otherOptions')}</summary>
        <div className="mt-2 flex min-w-0 flex-col gap-3">
          <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1.5 text-xs font-medium text-sub">{t('mcpSetup.profile')}</legend>
            <div className="grid min-w-0 items-start gap-1.5 sm:grid-cols-2">
              {MCP_PROFILES.map((p) => {
                const { name, hint } = PROFILE_LABEL[p]
                return <Choice key={p} name="mcp-profile" checked={profile === p} onChange={() => setProfile(p)} title={t(name)} hint={hint && t(hint)} />
              })}
            </div>
          </fieldset>

          {tokens && (
            <fieldset className="flex min-w-0 flex-col gap-1.5" data-testid="mcp-auth">
              <legend className="mb-1.5 text-xs font-medium text-sub">{t('mcpSetup.auth')}</legend>
              <div className="grid min-w-0 gap-1.5 sm:grid-cols-2">
                {(['oauth', 'token'] as const).map((a) => (
                  <Choice
                    key={a}
                    name="mcp-auth"
                    checked={authChoice === a}
                    onChange={() => setAuth(a)}
                    title={a === 'oauth' ? t('mcpSetup.authOauth') : t('mcpSetup.authToken')}
                    hint={a === 'oauth' ? t('mcpSetup.authOauthHint') : t('mcpSetup.authTokenHint')}
                  />
                ))}
              </div>
            </fieldset>
          )}
        </div>
      </details>

      <details className="text-xs text-sub" open={isLocalHttp}>
        <summary className="nd-tap relative cursor-pointer py-1 text-sm text-ink">{t('mcpSetup.helpTitle')}</summary>
        <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 leading-relaxed">
          <li>{t('mcpSetup.helpPublicUrl')}</li>
          <li>{t('mcpSetup.helpClaudeAi')}</li>
          <li>{t('mcpSetup.helpClaudeCodeLogin')}</li>
          <li>{t('mcpSetup.helpClaudeCodeHttp')}</li>
          <li>{t('mcpSetup.helpSelfSigned')}</li>
          <li>{t('mcpSetup.helpProfileChange')}</li>
        </ul>
      </details>
      </div>
    </section>
  )
}
