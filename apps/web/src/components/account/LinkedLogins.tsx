import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { LinkedLoginDTO, MySlackLinkDTO } from '@inkling/shared'
import { ApiError, useAuthMode, useMe, useOidcLink, useOidcUnlink } from '../../api'
import { getLocale, useT } from '../../i18n'
import { oidcErrorText } from '../../pages/Login'
import { useMySlackLinks, useRemoveMySlackLink } from '../../slackApi'
import { Modal } from '../Modal'
import { Row } from '../SettingsRows'
import { Spinner } from '../Spinner'

const smallBtn =
  'rounded-md border border-line px-2 py-1 max-sm:min-h-10 max-sm:px-3 text-xs text-ink transition-colors duration-150 hover:bg-hover disabled:opacity-40'
const btn =
  'flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition duration-150 disabled:opacity-60'
const btnPlain = `${btn} border border-line text-ink hover:bg-hover`
const btnMain = `${btn} bg-accent text-white hover:opacity-90 active:scale-[.98]`
const btnDanger = `${btn} bg-red-600 text-white hover:opacity-90 active:scale-[.98]`
const input =
  'w-full rounded-md border border-line bg-app px-3 py-2 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'

const day = (iso: string) => new Date(iso).toLocaleDateString(getLocale())

type Asking = { what: 'connect' } | { what: 'disconnect'; login: LinkedLoginDTO } | { what: 'slack'; link: MySlackLinkDTO } | null

/**
 * Settings › Account › Sign-in methods: OpenID Connect identities linked to this account and "Connect
 * <name>" for a local account that has none yet (docs/adr/1161-*, 2845-*). Connecting and disconnecting
 * ask for the password again: a browser someone left signed in must not be enough. The only way into an
 * account without a password here has no button. Slack accounts linked to mine are listed below.
 */
export function LinkedLogins() {
  const t = useT()
  const me = useMe()
  const mode = useAuthMode()
  const slack = useMySlackLinks()
  const link = useOidcLink()
  const unlink = useOidcUnlink()
  const unlinkSlack = useRemoveMySlackLink()
  const location = useLocation()
  const navigate = useNavigate()
  const [asking, setAsking] = useState<Asking>(null)
  const [error, setError] = useState<string | null>(null)
  const oidcName = mode.data?.oidc?.name ?? null

  // A failed connect comes back as ?oidc_error=CODE on this page: show it once, then drop it from the URL.
  useEffect(() => {
    const code = new URLSearchParams(location.search).get('oidc_error')
    if (!code) return
    setError(oidcErrorText(code, oidcName ?? 'SSO'))
    const q = new URLSearchParams(location.search)
    q.delete('oidc_error')
    const rest = q.toString()
    navigate({ pathname: location.pathname, search: rest ? `?${rest}` : '', hash: location.hash }, { replace: true })
  }, [location.search, location.pathname, location.hash, navigate, oidcName])

  const user = me.data
  if (!user) return null
  const logins = user.logins ?? []
  const slackLinks = slack.data ?? []
  const local = user.origin === 'local'
  const canConnect = !!oidcName && local && !logins.some((l) => l.name === oidcName)
  if (logins.length === 0 && !canConnect && slackLinks.length === 0) return null

  const connect = async (password: string, code?: string) => {
    const r = await link.mutateAsync({ returnTo: `${location.pathname}${location.search}#account`, password, code })
    window.location.assign(r.url)
  }

  return (
    <>
      {logins.map((l) => (
        <Row
          key={l.id ?? `${l.name}:${l.linkedAt}`}
          title={l.email ? `${l.name} · ${l.email}` : l.name}
          desc={
            <>
              {t('settings.loginLinked', { date: day(l.linkedAt) })}
              {l.lastUsedAt && ` · ${t('settings.loginLastUsed', { date: day(l.lastUsedAt) })}`}
              {l.removable === false && ` · ${t('settings.loginOnly')}`}
            </>
          }
        >
          {l.id && l.removable && (
            <button type="button" className={smallBtn} onClick={() => setAsking({ what: 'disconnect', login: l })} aria-label={t('settings.loginDisconnectName', { name: l.name })}>
              {t('settings.loginDisconnect')}
            </button>
          )}
        </Row>
      ))}
      {canConnect && (
        <Row
          title={logins.length === 0 ? t('settings.logins') : t('settings.loginConnect', { name: oidcName })}
          desc={error ?? (logins.length === 0 ? t('settings.loginConnectHint', { name: oidcName }) : undefined)}
        >
          <button type="button" className={smallBtn} onClick={() => { setError(null); setAsking({ what: 'connect' }) }}>
            {t('settings.loginConnect', { name: oidcName })}
          </button>
        </Row>
      )}
      {!canConnect && error && <Row title={t('settings.logins')} desc={error} />}
      {slackLinks.map((l) => (
        <Row key={l.workspaceId} title={`Slack · ${l.workspaceName}`} desc={t(l.method === 'email' ? 'settings.slackByEmail' : 'settings.slackLinked', { date: day(l.linkedAt) })}>
          {l.method === 'link' && <button type="button" className={smallBtn} onClick={() => setAsking({ what: 'slack', link: l })} aria-label={t('settings.loginDisconnectName', { name: `Slack · ${l.workspaceName}` })}>
            {t('settings.loginDisconnect')}
          </button>}
        </Row>
      ))}
      {asking?.what === 'connect' && (
        <ProofDialog
          title={t('settings.loginConnect', { name: oidcName ?? 'SSO' })}
          submitLabel={t('settings.loginContinue')}
          needsPassword
          needsCode={!!user.twoFactor}
          onClose={() => setAsking(null)}
          onSubmit={(p, c) => connect(p!, c)}
          errorText={(err) => (err.code.startsWith('OIDC_') ? oidcErrorText(err.code, oidcName ?? 'SSO') : err.message)}
        >
          {t('settings.loginConnectAsk', { name: oidcName ?? 'SSO' })}
        </ProofDialog>
      )}
      {asking?.what === 'disconnect' && (
        <ProofDialog
          title={t('settings.loginDisconnectName', { name: asking.login.name })}
          submitLabel={t('settings.loginDisconnect')}
          danger
          needsPassword={local}
          needsCode={local && !!user.twoFactor}
          onClose={() => setAsking(null)}
          onSubmit={async (password, code) => {
            await unlink.mutateAsync({ id: asking.login.id!, password, code })
            setAsking(null)
          }}
          errorText={(err) => err.message}
        >
          <p>{t('settings.loginDisconnectAsk', { name: asking.login.email ? `${asking.login.name} (${asking.login.email})` : asking.login.name })}</p>
          <p className="mt-2 text-sub">{t('settings.loginDisconnectUnknown')}</p>
        </ProofDialog>
      )}
      {asking?.what === 'slack' && (
        <ProofDialog
          title={t('settings.loginDisconnectName', { name: 'Slack' })}
          submitLabel={t('settings.loginDisconnect')}
          danger
          onClose={() => setAsking(null)}
          onSubmit={async () => {
            await unlinkSlack.mutateAsync(asking.link.workspaceId)
            setAsking(null)
          }}
          errorText={(err) => err.message}
        >
          {t('settings.slackDisconnectAsk', { name: asking.link.workspaceName })}
        </ProofDialog>
      )}
    </>
  )
}

/** A question answered with the password (and a two-step code), or with the button alone. */
function ProofDialog({
  title,
  submitLabel,
  danger = false,
  needsPassword = false,
  needsCode = false,
  onClose,
  onSubmit,
  errorText,
  children,
}: {
  title: string
  submitLabel: string
  danger?: boolean
  needsPassword?: boolean
  needsCode?: boolean
  onClose: () => void
  onSubmit: (password?: string, code?: string) => Promise<void>
  errorText: (err: ApiError) => string
  children: ReactNode
}) {
  const t = useT()
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSubmit(needsPassword ? password : undefined, needsCode ? code : undefined)
    } catch (err) {
      setError(err instanceof ApiError ? errorText(err) : t('settings.changeFailed'))
      setBusy(false)
    }
  }
  return (
    <Modal open onClose={onClose} title={title} size="sm">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="text-sm leading-relaxed text-ink">{children}</div>
        {needsPassword && (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-sub">{t('settings.currentPassword')}</span>
            <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" className={input} />
          </label>
        )}
        {needsCode && (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-sub">{t('accountLifecycle.code')}</span>
            <input type="text" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" inputMode="numeric" className={input} />
          </label>
        )}
        {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnPlain} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className={danger ? btnDanger : btnMain} disabled={busy || (needsPassword && !password) || (needsCode && !code)}>
            {busy && <Spinner size={14} className="border-white/40 border-t-white" />}
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  )
}
