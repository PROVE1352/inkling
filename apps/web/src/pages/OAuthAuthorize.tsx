import { useState } from 'react'
import { Navigate, useLocation, useSearchParams } from 'react-router'
import { ApiError, useMe, useOAuthAuthorize, useOAuthClientInfo } from '../api'
import { Spinner } from '../components/Spinner'
import { authGate } from '../lib/authGate'
import { AuthWait } from '../components/AuthWait'
import { fmtList, useT } from '../i18n'
import type { AccessRange } from '@inkling/shared'
import { RangePicker } from '../components/RangePicker'
import { Button, buttonClass } from '../components/ui/Button'
import { Choice } from '../components/ui/Field'

/**
 * OAuth consent screen for MCP connectors (/oauth/authorize).
 * Claude Code, claude.ai and others open this URL in the browser. If not signed in, the user goes
 * through the normal sign-in screen (?next=original path+query) and comes back; the allow/deny decision
 * is sent to the server, and the browser then goes to the app callback URL the server validated and
 * returned. A wrong client_id/redirect_uri shows an error and never redirects.
 */
export function OAuthAuthorize() {
  const t = useT()
  const [params] = useSearchParams()
  const location = useLocation()
  const me = useMe()
  const clientId = params.get('client_id') ?? ''
  const redirectUri = params.get('redirect_uri') ?? ''
  const info = useOAuthClientInfo(clientId, redirectUri, !!me.data, params.get('scope') ?? '')
  const authorize = useOAuthAuthorize()
  const [leaving, setLeaving] = useState<'allow' | 'deny' | null>(null)
  // Access choice (docs/adr/0935-*): null = follow the request (read+write unless the client asked
  // for read only). A read-only request cannot be widened here; the server enforces that too.
  const [accessChoice, setAccessChoice] = useState<'read' | 'write' | null>(null)
  const readOnlyRequested = info.data?.requestedAccess === 'read'
  const access: 'read' | 'write' = readOnlyRequested ? 'read' : (accessChoice ?? 'write')
  // What the connection may see (docs/adr/1200-*); null while a workspace or page is still to be picked.
  const [range, setRange] = useState<AccessRange | null>({ kind: 'all' })
  // Loopback callbacks (CLIs such as Codex, Claude Code) show instructions instead of redirecting right
  // away — if the CLI runs on a remote server over SSH, nothing listens on the browser's 127.0.0.1 and
  // the redirect ends in "can't connect".
  const [loopbackUrl, setLoopbackUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const gate = authGate(me)
  if (gate === 'login') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (gate !== 'ok' || !me.data) return <AuthWait me={me} />

  const decide = (decision: 'allow' | 'deny') => {
    authorize.mutate(
      {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: params.get('response_type') ?? undefined,
        code_challenge: params.get('code_challenge') ?? undefined,
        code_challenge_method: params.get('code_challenge_method') ?? undefined,
        state: params.get('state') ?? undefined,
        scope: params.get('scope') ?? undefined,
        resource: params.get('resource') ?? undefined,
        decision,
        access,
        ...(decision === 'allow' && range ? { range } : {}),
      },
      {
        onSuccess: ({ redirectTo }) => {
          setLeaving(decision)
          if (decision === 'allow' && isLoopback(redirectTo)) {
            setLoopbackUrl(redirectTo)
            return
          }
          window.location.assign(redirectTo)
        },
      },
    )
  }

  let body: React.ReactNode
  if (!clientId || !redirectUri) {
    body = <p className="text-sm text-red-600">{t('oauth.badRequest')}</p>
  } else if (info.isLoading) {
    body = (
      <div className="flex justify-center py-6">
        <Spinner size={20} />
      </div>
    )
  } else if (info.isError || !info.data) {
    body = (
      <p className="text-sm text-red-600">
        {info.error instanceof ApiError ? info.error.message : t('oauth.checkFailed')}
      </p>
    )
  } else if (loopbackUrl) {
    const cmd = `curl -s '${loopbackUrl.replace(/'/g, "'\\''")}'`
    body = (
      <>
        <p className="text-sm text-ink">{t('oauth.allowedPick')}</p>
        <a
          href={loopbackUrl}
          className={buttonClass('primary')}
        >
          {t('oauth.backToLocalApp')}
        </a>
        <div className="flex flex-col gap-1.5">
          <p className="text-xs text-sub">
            {withBold(t('oauth.sshHint'))}
          </p>
          <code className="nd-code block break-all">
            {cmd}
          </code>
          <Button
            onClick={() => {
              void navigator.clipboard?.writeText(cmd).then(() => setCopied(true))
            }}
          >
            {copied ? t('common.copied') : t('oauth.copyCommand')}
          </Button>
        </div>
      </>
    )
  } else if (leaving) {
    body = (
      <p className="text-sm text-sub">
        {leaving === 'allow' ? t('oauth.connected') : t('oauth.denied')} {t('oauth.returning')}
      </p>
    )
  } else {
    const name = info.data.client.name
    const notice = info.data.nameNotice
    const doc = info.data.metadataDocument
    body = (
      <>
        <p className="text-sm text-ink">
          <strong className="font-semibold">{name}</strong>
          {t('oauth.requestSuffix')}
        </p>
        {doc && (
          // The name comes from the app's own document; the client_id host is what identifies it (docs/adr/2282-*).
          <div data-testid="oauth-client-host" className="rounded-md bg-hover px-3 py-2 text-xs leading-relaxed">
            <p className="font-medium text-ink">
              {t('oauthCimd.identity', { host: doc.host })}
            </p>
            <p className="text-sub">{t('oauthCimd.identityHint', { host: doc.host })}</p>
          </div>
        )}
        {doc?.loopbackRedirect && (
          <p
            role="alert"
            data-testid="oauth-loopback-warning"
            className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
          >
            {t('oauthCimd.loopbackWarn', { host: doc.host })}
          </p>
        )}
        {notice && (
          // The app name equals a member's display name: warn (common names) or say where it will be refused.
          <p
            role="alert"
            data-testid="oauth-name-notice"
            className={`rounded-md border px-2.5 py-2 text-xs leading-relaxed ${
              notice.blocking
                ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
            }`}
          >
            {notice.blocking
              ? t('oauth.nameNoticeBlock', { member: notice.member, workspaces: fmtList(notice.workspaces) })
              : t('oauth.nameNoticeWarn', {
                  member: notice.member,
                  workspaces: fmtList(notice.workspaces),
                  you: me.data.name,
                  app: name,
                })}
          </p>
        )}
        <fieldset className="flex min-w-0 flex-col gap-0.5">
          <legend className="mb-1.5 text-xs font-medium text-sub">{t('oauth.accessLabel')}</legend>
          {(['write', 'read'] as const).map((opt) => (
            <Choice
              key={opt}
              name="oauth-access"
              checked={access === opt}
              disabled={opt === 'write' && readOnlyRequested}
              onChange={() => setAccessChoice(opt)}
              title={opt === 'write' ? t('oauth.accessWrite') : t('oauth.accessRead')}
              hint={opt === 'write' ? t('oauth.accessWriteHint') : t('oauth.accessReadHint')}
            />
          ))}
          {readOnlyRequested && <p className="text-xs text-sub">{t('oauth.accessReadRequested')}</p>}
        </fieldset>
        <RangePicker name="oauth-range" onChange={setRange} />
        <p className="-mt-1 text-xs text-sub">{t('oauth.rangeNote')}</p>
        <ul className="list-disc space-y-1 pl-5 text-xs text-sub">
          <li>{access === 'write' ? t('oauth.scopeRead') : t('oauth.scopeReadOnly')}</li>
          <li>{t('oauth.scopePrivate')}</li>
          {access === 'write' && <li>{t('oauth.scopeTrash')}</li>}
          <li>{t('oauth.scopeRevoke')}</li>
        </ul>
        <p className="text-xs text-sub">
          {t('oauth.account', { name: me.data.name, email: me.data.email, host: info.data.redirectHost })}
        </p>
        {authorize.isError && (
          <p className="text-xs text-red-600">
            {authorize.error instanceof ApiError ? authorize.error.message : t('oauth.failed')}
          </p>
        )}
        <div className="mt-1 flex gap-2">
          <Button className="flex-1" disabled={authorize.isPending} onClick={() => decide('deny')}>
            {t('oauth.deny')}
          </Button>
          <Button className="flex-1" variant="primary" busy={authorize.isPending} disabled={!range} onClick={() => decide('allow')}>
            {t('oauth.allow')}
          </Button>
        </div>
      </>
    )
  }

  return (
    <div className="nd-ground flex min-h-full items-center justify-center px-3 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2">
          <img src="/icon.svg" alt="Inkling" className="h-12 w-12" />
          <h1 className="text-xl font-bold text-ink">{t('oauth.title')}</h1>
        </div>
        <div className="nd-panel flex flex-col gap-4 p-5!">{body}</div>
      </div>
    </div>
  )
}

/** Renders `**text**` segments of a translated string in bold. */
function withBold(s: string): React.ReactNode {
  return s.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))
}

function isLoopback(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  } catch {
    return false
  }
}
