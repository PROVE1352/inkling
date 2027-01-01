import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import type { FirstTaskDTO } from '@inkling/shared'
import { useMe, useWorkspaces } from '../api'
import { AuthWait } from '../components/AuthWait'
import { CheckIcon, CopyIcon } from '../components/Icons'
import { FullScreenSpinner } from '../components/Spinner'
import { Button, buttonClass } from '../components/ui/Button'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { useT, type TKey } from '../i18n'
import { authGate } from '../lib/authGate'
import { copyText } from '../lib/clipboard'
import { CLAUDE_LOGIN, SERVER_NAME, buildMcpConfig, cursorInstallLink, mcpObstacle, mcpServerUrl, type McpClient, type McpObstacle } from '../lib/mcpConfig'
import { isHandheld, isWindows } from '../lib/platform'
import { markAgentNoticeShown } from '../onboarding/agentNotice'
import { useFirstTask, useOnboarding } from '../onboarding/api'
import { AI_CONNECT_PATH, connectAiPath } from '../onboarding/firstSteps'

// "Which AI do you use?" (docs/adr/3270-*): where an invite link leads somebody whose AI is not connected yet. The app, then the one
// way to connect it, then a first task for it. The commands are those of the settings (lib/mcpConfig.ts). The app picked is in the
// address, so that a reload keeps it and the link works on another computer.

/** The name of each; the last has none. */
const APPS: [McpClient, string][] = [
  ['claude-code', 'Claude Code'],
  ['codex', 'Codex'],
  ['cursor', 'Cursor'],
  ['chatgpt', 'ChatGPT'],
  ['claude-ai', 'Claude'],
  ['generic', ''],
]
/** These are set up on a computer: a terminal, or an app that only exists there. */
const ON_COMPUTER: McpClient[] = ['claude-code', 'codex', 'cursor']
const BLOCKED: Record<McpObstacle, TKey> = { internet: 'connectAi.blocked.internet', https: 'connectAi.blocked.https', port: 'connectAi.blocked.port' }

/** Signed-out visitors go to /login carrying next: the link may have been taken from a phone to a computer. */
export function ConnectAi() {
  const me = useMe()
  const { pathname, search } = useLocation()
  const { wsId = '' } = useParams()
  const gate = authGate(me)
  if (gate === 'login') return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />
  if (gate !== 'ok') return <AuthWait me={me} />
  return <ForMember key={wsId} wsId={wsId} trial={!!me.data?.trial} />
}

function ForMember({ wsId, trial }: { wsId: string; trial: boolean }) {
  const navigate = useNavigate()
  const { state } = useLocation()
  const [params] = useSearchParams()
  const workspaces = useWorkspaces()
  const onboarding = useOnboarding({ waitForAgent: 'signIn' })
  const connected = !!onboarding && (onboarding.agentConnected || !!onboarding.agentSignedIn)
  const ws = workspaces.data?.find((w) => w.id === wsId)
  const first = useFirstTask(wsId, connected && !!ws)
  const origin = window.location.origin
  const app = APPS.find(([id]) => id === params.get('app') && !mcpObstacle(id, origin))?.[0] ?? null
  const home = `/w/${wsId}`

  // said here: the app does not say it again
  useEffect(() => {
    if (connected) markAgentNoticeShown()
  }, [connected])

  // Leaving takes this screen out of the history: Back from the workspace does not ask again. The app picked is an entry of its own.
  const leaving = useRef(false)
  const leave = () => {
    if ((state as { picked?: boolean } | null)?.picked) {
      leaving.current = true
      navigate(-1)
    } else navigate(home, { replace: true })
  }
  useLayoutEffect(() => {
    if (leaving.current && !app) navigate(home, { replace: true })
  }, [app, home, navigate])

  // the list may be from before the person joined
  if (!ws) return workspaces.isFetching || workspaces.isPending ? <FullScreenSpinner /> : <Navigate to="/" replace />
  if (ws.role === 'guest' || trial || ws.twoFactor?.state === 'blocked') return <Navigate to={home} replace />
  return (
    <ConnectAiView
      ws={ws}
      origin={origin}
      app={app}
      connected={connected}
      waiting={!!onboarding}
      task={first.isPending ? undefined : (first.data ?? { board: null })}
      onPick={(id) => navigate(connectAiPath(wsId, id), { state: { picked: true } })}
      onLeave={leave}
    />
  )
}

export function ConnectAiView({
  ws,
  origin,
  app,
  connected,
  waiting,
  task,
  handheld = isHandheld,
  windows = isWindows,
  onPick,
  onLeave,
}: {
  ws: { id: string; name: string; icon: string | null }
  origin: string
  app: McpClient | null
  connected: boolean
  /** The server tells when an AI connects. */
  waiting: boolean
  /** undefined while it is looked up */
  task: FirstTaskDTO | undefined
  handheld?: boolean
  windows?: boolean
  onPick: (app: McpClient) => void
  onLeave: () => void
}) {
  const t = useT()
  const name = (id: McpClient | null) => APPS.find(([x]) => x === id)?.[1] || null
  const step = connected ? 'first' : (app ?? 'pick')
  // what was pressed is gone: a keyboard and a screen reader go on from the title
  const title = useRef<HTMLHeadingElement>(null)
  const shown = useRef(step)
  useEffect(() => {
    if (shown.current !== step) title.current?.focus()
    shown.current = step
  }, [step])
  const heading = (text: string) => (
    <h1 ref={title} tabIndex={-1} className="mb-5 text-[1.5625rem] font-semibold leading-snug tracking-tight text-ink outline-none [overflow-wrap:anywhere]">
      {text}
    </h1>
  )
  const quiet = 'nd-tap relative shrink-0 text-sm text-sub hover:text-ink hover:underline'

  return (
    <main className="nd-ground flex min-h-full items-center justify-center break-keep px-4 pb-20 pt-10" data-testid="connect-ai" data-step={step}>
      <div className="w-full min-w-0 max-w-[28.75rem]">
        <div className="mb-5 flex min-w-0 items-center gap-2 text-sm text-sub">
          <WorkspaceAvatar name={ws.name} icon={ws.icon} size={22} />
          <span className="truncate">{ws.name}</span>
        </div>
        {connected ? (
          <>
            <p role="status" className="mb-5 flex items-center gap-2.5 text-[0.9375rem] text-ink">
              <CheckIcon size={17} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
              {t('connectAi.connected', { app: name(app) ?? 'AI' })}
            </p>
            {heading(t('connectAi.first'))}
            {task ? (
              <CopyBox text={task.board ? t('connectAi.askTask', { board: oneLine(task.board.title) }) : t('connectAi.askSummary', { name: oneLine(ws.name) })} />
            ) : (
              <div className="nd-panel min-h-16" aria-busy />
            )}
            <div className="mt-5 flex justify-end">
              <button type="button" className={quiet} onClick={onLeave} data-testid="connect-ai-open">
                {t('connectAi.open')}
              </button>
            </div>
          </>
        ) : app ? (
          <>
            {heading(t('connectAi.title', { app: name(app) ?? t('connectAi.other') }))}
            {handheld && ON_COMPUTER.includes(app) ? (
              <>
                <Say>{t('connectAi.onComputer')}</Say>
                <CopyBox mono text={origin + connectAiPath(ws.id, app)} />
              </>
            ) : (
              <HowTo app={app} origin={origin} windows={windows} />
            )}
            <div className="mt-5 flex items-center justify-between gap-4">
              <span role="status" className="text-sm text-sub">
                {waiting && t('connectAi.waiting')}
              </span>
              <button type="button" className={quiet} onClick={onLeave} data-testid="connect-ai-later">
                {t('connectAi.later')}
              </button>
            </div>
            {!handheld && <Trouble app={app} origin={origin} />}
          </>
        ) : (
          <>
            {heading(t('connectAi.pick'))}
            <ul className="grid grid-cols-2 gap-2.5">
              {APPS.map(([id, label]) => {
                const blocked = mcpObstacle(id, origin)
                const box = 'nd-tile h-full min-h-[3.4375rem]! w-full px-4.5! text-[0.9375rem]!'
                return (
                  <li key={id} className="min-w-0">
                    {blocked ? (
                      <div className={`${box} flex-col items-start! justify-center gap-0.5! text-sub!`} data-testid={`connect-ai-app-${id}`} data-blocked={blocked}>
                        <span>{label}</span>
                        <span className="text-xs font-normal leading-snug">{t(BLOCKED[blocked])}</span>
                      </div>
                    ) : (
                      <button type="button" className={box} onClick={() => onPick(id)} data-testid={`connect-ai-app-${id}`}>
                        {label || t('connectAi.other')}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
            <div className="mt-5 flex justify-center">
              <button type="button" className={quiet} onClick={onLeave} data-testid="connect-ai-without">
                {t('connectAi.without')}
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  )
}

/** The one way to connect this app. */
function HowTo({ app, origin, windows }: { app: McpClient; origin: string; windows: boolean }) {
  const t = useT()
  const config = buildMcpConfig({ client: app, auth: 'oauth', profile: 'full', origin, shell: windows ? 'powershell' : 'posix' })
  const address = mcpServerUrl(origin, 'full')
  const out = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">
      {text}
    </a>
  )
  switch (app) {
    case 'claude-code':
    case 'codex': {
      const where: TKey = windows ? 'connectAi.powershell' : 'connectAi.terminal'
      return (
        <>
          <Say>{t(where)}</Say>
          <CopyBox mono text={config.text} />
          {/* `codex mcp add` replaces an entry of the same name without asking (docs/adr/3270-*) */}
          {app === 'codex' && <p className="mt-2.5 text-sm text-sub">{t('connectAi.codexReplaces')}</p>}
        </>
      )
    }
    case 'cursor':
      return (
        <>
          <a href={cursorInstallLink(origin)} className={buttonClass('primary')} data-testid="connect-ai-cursor">
            {t('connectAi.cursorAdd')}
          </a>
          <p className="mt-2.5 text-sm text-sub">{t('connectAi.cursor')}</p>
        </>
      )
    case 'chatgpt':
      return (
        <Steps
          first={withNode(t('connectAi.chatgpt1', { link: MARK }), out('https://chatgpt.com/plugins', 'chatgpt.com/plugins'))}
          second={t('connectAi.chatgpt2')}
          address={address}
          third={t('connectAi.chatgpt3')}
        />
      )
    case 'claude-ai':
      return (
        <Steps
          first={withNode(t('connectAi.claude1', { link: MARK }), out('https://claude.ai/customize/connectors', t('connectAi.claudeLink')))}
          second={t('connectAi.claude2')}
          address={address}
          third={t('connectAi.claude3')}
        />
      )
    default:
      return (
        <>
          <Say>{t('connectAi.generic')}</Say>
          <CopyBox mono text={address} />
          <Link to={AI_CONNECT_PATH} className="mt-2.5 inline-block text-sm text-accent hover:underline">
            {t('connectAi.perApp')}
          </Link>
        </>
      )
  }
}

/** Folded: what to do when the one way does not work. Nothing for the apps with nothing to say. */
function Trouble({ app, origin }: { app: McpClient; origin: string }) {
  const t = useT()
  const code = (text: string) => <code className="font-mono text-xs text-ink">{text}</code>
  const lines: ReactNode[] =
    app === 'claude-code'
      ? [withNode(t('connectAi.exists', { command: MARK }), code(CLAUDE_LOGIN)), t('connectAi.oldClaude')]
      : app === 'codex'
        ? [withNode(t('connectAi.codexLogin', { command: MARK }), code(`codex mcp login ${SERVER_NAME}`))]
        : app === 'cursor'
          ? [t('connectAi.cursorFile')]
          : app === 'claude-ai'
            ? [t('connectAi.claudeTeam')]
            : []
  if (!lines.length) return null
  return (
    <details className="mt-3 text-sm text-sub" data-testid="connect-ai-trouble">
      <summary className="nd-tap relative w-fit cursor-pointer py-1">{t('connectAi.trouble')}</summary>
      <div className="mt-1.5 flex flex-col gap-2 leading-relaxed">
        {lines.map((l, i) => (
          <p key={i}>{l}</p>
        ))}
        {app === 'cursor' && <CopyBox mono text={buildMcpConfig({ client: 'cursor', auth: 'oauth', profile: 'full', origin }).text} />}
      </div>
    </details>
  )
}

function Steps({ first, second, address, third }: { first: ReactNode; second: string; address: string; third: string }) {
  return (
    <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm leading-relaxed text-ink marker:text-sub">
      <li>{first}</li>
      <li>
        {second}
        <div className="-ml-5 mt-2">
          <CopyBox mono text={address} />
        </div>
      </li>
      <li>{third}</li>
    </ol>
  )
}

const Say = ({ children }: { children: ReactNode }) => <p className="mb-2.5 text-sm text-sub">{children}</p>

/** What to copy, whole, with its button beside it; the button never lies over the text. */
function CopyBox({ text, mono = false }: { text: string; mono?: boolean }) {
  const t = useT()
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)
  const copy = async () => {
    setCopied((await copyText(text)) ? 'ok' : 'fail')
    window.setTimeout(() => setCopied(null), 1500)
  }
  return (
    <div className="nd-panel flex min-w-0 items-start gap-3.5 px-4! py-3.5!">
      <pre
        className={`min-w-0 flex-1 select-all self-center whitespace-pre-wrap text-ink ${mono ? 'font-mono text-[0.8125rem] leading-relaxed break-all' : 'font-sans text-[0.9375rem] leading-relaxed [overflow-wrap:anywhere]'}`}
        data-testid="connect-ai-text"
      >
        {text}
      </pre>
      <Button variant="primary" icon={copied === 'ok' ? <CheckIcon size={15} /> : <CopyIcon size={15} />} onClick={() => void copy()} data-testid="connect-ai-copy">
        <span aria-live="polite">{copied === 'ok' ? t('common.copied') : copied === 'fail' ? t('members.copyFailed') : t('common.copy')}</span>
      </Button>
    </div>
  )
}

const MARK = '\u0000'
/** A sentence with a link or a command where its placeholder is. */
function withNode(text: string, node: ReactNode): ReactNode {
  const [before, after = ''] = text.split(MARK)
  return (
    <>
      {before}
      {node}
      {after}
    </>
  )
}

/** A title goes into a sentence for an AI: on one line, and not the whole of a very long one. */
const oneLine = (s: string) => {
  const line = s.replace(/\s+/g, ' ').trim()
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}
