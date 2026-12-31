import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { slackLinkCodeSchema } from '@inkling/shared'
import { ApiError, useLogout, useMe } from '../api'
import { useConfirmSlackLink, useSlackLinkPreview } from '../slackApi'
import { Spinner } from '../components/Spinner'
import { authGate } from '../lib/authGate'
import { AuthWait } from '../components/AuthWait'
import { AUTH_PANEL, AuthScreen } from '../components/auth/AuthScreen'
import { Button, buttonClass } from '../components/ui/Button'
import { Notice } from '../components/ui/Notice'
import { useT } from '../i18n'

// /slack/link#code=… — links the Slack account that typed `/inkling link` to the signed-in Inkling
// account (docs/adr/1800-* .. 1806-*). The one-time code is read from the URL fragment only: a
// fragment is never sent to the server in a request line, so it stays out of access logs.
//
// Sign-in: the code is moved into this tab's sessionStorage and the fragment is dropped from the
// address bar once signed in. A signed-out visitor goes to /login?next=/slack/link (the code is not
// put into next, so it never reaches a query string or the OIDC returnTo) and finds the code again
// in sessionStorage on the way back. When storage is unavailable the page asks them to sign in and
// open the link from Slack again.

const STASH_KEY = 'inkling.slackLinkCode'
const HERE = '/slack/link'

function codeFromHash(hash: string): string | null {
  const raw = new URLSearchParams(hash.replace(/^#/, '')).get('code')
  if (!raw) return null
  const parsed = slackLinkCodeSchema.safeParse({ code: raw })
  return parsed.success ? parsed.data.code : null
}

function readStash(): string | null {
  try {
    return window.sessionStorage.getItem(STASH_KEY)
  } catch {
    return null
  }
}

function writeStash(code: string | null): boolean {
  try {
    if (code) window.sessionStorage.setItem(STASH_KEY, code)
    else window.sessionStorage.removeItem(STASH_KEY)
    return true
  } catch {
    return false
  }
}

function Card({ children }: { children: ReactNode }) {
  return (
    <AuthScreen>
      <div className={`${AUTH_PANEL} text-center`}>{children}</div>
    </AuthScreen>
  )
}

export function SlackLink() {
  const t = useT()
  const location = useLocation()
  const navigate = useNavigate()
  const me = useMe()
  const logout = useLogout()
  const confirm = useConfirmSlackLink()

  // Read once: the fragment wins over an older stashed code.
  const [{ code, stashed }] = useState(() => {
    const fromHash = codeFromHash(window.location.hash)
    if (fromHash) return { code: fromHash, stashed: writeStash(fromHash) }
    const old = readStash()
    return { code: old, stashed: old !== null }
  })
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<{ title: string; hint?: string } | null>(null)

  const gate = authGate(me)
  const signedIn = gate === 'ok' && !!me.data
  const preview = useSlackLinkPreview(code, signedIn && !done)
  const previewStatus = preview.error instanceof ApiError ? preview.error.status : null

  // Signed in: drop the code from the address bar (history, Referer). Signed out, the redirect to
  // /login below replaces this entry anyway.
  useEffect(() => {
    if (signedIn && location.hash) navigate({ pathname: location.pathname, search: location.search }, { replace: true })
  }, [signedIn, location.hash, location.pathname, location.search, navigate])

  // An unknown / expired / used code is of no further use.
  useEffect(() => {
    if (previewStatus === 404) writeStash(null)
  }, [previewStatus])

  if (gate === 'loading' || gate === 'unreachable') return <AuthWait me={me} />

  const goHome = (
    <Button onClick={() => navigate('/', { replace: true })}>{t('verify.toHome')}</Button>
  )

  if (!code && !done) {
    return (
      <Card>
        <p className="text-base font-semibold text-ink">{t('slack.linkNoCode')}</p>
        <p className="text-sm leading-relaxed text-sub">{t('slack.linkNewHint')}</p>
        {goHome}
      </Card>
    )
  }

  if (!signedIn) {
    const login = `/login?next=${encodeURIComponent(HERE)}`
    // The code waits in sessionStorage; without storage it cannot survive the sign-in detour.
    if (stashed) return <Navigate to={login} replace />
    return (
      <Card>
        <p className="text-base font-semibold text-ink">{t('slack.linkTitle')}</p>
        <p className="text-sm text-ink">{t('slack.linkSignInFirst')}</p>
        <Link to={login} replace className={buttonClass('primary')}>
          {t('auth.signIn')}
        </Link>
      </Card>
    )
  }

  if (done) {
    return (
      <Card>
        <p className="text-base font-semibold text-ink">{t('slack.linkDone')}</p>
        <Link to={`/w/${done}`} replace className={buttonClass('primary')}>
          {t('slack.linkOpenWorkspace')}
        </Link>
      </Card>
    )
  }

  if (preview.isLoading) {
    return (
      <Card>
        <div className="flex justify-center">
          <Spinner size={24} />
        </div>
      </Card>
    )
  }

  const inv = preview.data
  if (preview.isError || !inv) {
    const title =
      previewStatus === 404
        ? t('slack.linkExpired')
        : previewStatus === 403
          ? t('slack.linkNotMemberGeneric')
          : preview.error instanceof ApiError
            ? preview.error.message
            : t('slack.linkFailed')
    const hint = previewStatus === 403 ? t('slack.linkNotMemberHint') : t('slack.linkNewHint')
    return (
      <Card>
        <p className="text-base font-semibold text-ink">{title}</p>
        <p className="text-sm leading-relaxed text-sub">{hint}</p>
        {goHome}
      </Card>
    )
  }

  const submit = () => {
    setError(null)
    confirm.mutate(code!, {
      onSuccess: (r) => {
        writeStash(null)
        setDone(r.workspaceId)
      },
      onError: (err) => {
        if (err instanceof ApiError && err.status === 403) {
          setError({ title: t('slack.linkNotMember', { workspace: inv.workspaceName }), hint: t('slack.linkNotMemberHint') })
        } else if (err instanceof ApiError && err.status === 404) {
          writeStash(null)
          setError({ title: t('slack.linkExpired'), hint: t('slack.linkNewHint') })
        } else {
          setError({ title: err instanceof ApiError ? err.message : t('slack.linkFailed') })
        }
      },
    })
  }
  const cancel = () => {
    writeStash(null)
    navigate('/', { replace: true })
  }
  const switchAccount = () =>
    logout.mutate(undefined, {
      onSettled: () => navigate(`/login?next=${encodeURIComponent(HERE)}`, { replace: true }),
    })

  return (
    <Card>
      <p className="text-base font-semibold text-ink">{t('slack.linkTitle')}</p>
      <p className="text-sm text-ink">
        {t('slack.linkBody', {
          slackUser: inv.slackUserId,
          team: inv.teamName ?? 'Slack',
          workspace: inv.workspaceName,
        })}
      </p>
      <p className="text-sm leading-relaxed text-sub">{t('slack.linkSignedInAs', { email: me.data!.email })}</p>
      {error && (
        <div className="text-left">
          <Notice tone="danger">
            {error.title}
            {error.hint && <span className="mt-0.5 block text-xs text-sub">{error.hint}</span>}
          </Notice>
        </div>
      )}
      <div className="flex gap-2">
        <Button className="flex-1" onClick={cancel} disabled={confirm.isPending}>
          {t('common.cancel')}
        </Button>
        <Button className="flex-1" variant="primary" onClick={submit} busy={confirm.isPending}>
          {t('slack.linkConfirm')}
        </Button>
      </div>
      <Button variant="quiet" className="-mb-2" onClick={switchAccount} disabled={logout.isPending || confirm.isPending}>
        {t('slack.linkOtherAccount')}
      </Button>
    </Card>
  )
}
