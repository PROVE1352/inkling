import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError, useLogout, useMe } from '../../api'
import { getLocaleChoice, useT } from '../../i18n'
import { AUTH_PANEL } from '../auth/AuthScreen'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { InstanceBadge } from '../InstanceBadge'
import { InstanceNotice } from '../InstanceNotice'
import { AccountDeletionSlot, ACCOUNT_DELETION_READY } from './AccountDeletionSlot'
import { ConsentItems } from './ConsentItems'
import { LegalLanguageSelect, LegalLinks } from './LegalLinks'
import { submitConsent, useLegal } from './legalApi'

/**
 * The consent screen (docs/adr/2519-*): instead of the app, for a signed-in person who has not agreed
 * to the current version of this server's documents (an account made without the sign-up form, or
 * documents changed since). The same notice and tick boxes as the sign-up form; agree, sign out
 * without agreeing, or delete the account.
 */
export function ConsentScreen() {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const me = useMe()
  const legal = useLegal(true)
  const logout = useLogout()
  const [checked, setChecked] = useState<Set<string>>(() => new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const shownVersion = useRef<string | null>(null)

  useEffect(() => {
    const v = legal.data?.version
    if (!v) return
    if (shownVersion.current && shownVersion.current !== v) {
      setChecked(new Set())
      setError(t('legal.versionChanged'))
    }
    shownVersion.current = v
  }, [legal.data?.version, t])

  const data = legal.data
  const ready = !!data && data.items.every((i) => !i.required || checked.has(i.id))

  const agree = async () => {
    if (!data || !ready || busy) return
    setBusy(true)
    setError(null)
    try {
      await submitConsent({ consents: data.items.filter((i) => checked.has(i.id)).map((i) => i.id), legalVersion: data.version })
      // A language picked on this screen stayed in this browser (saving it is not allowed before the
      // consent): save it now, or the next /auth/me would switch back to the saved one.
      const choice = getLocaleChoice()
      if (me.data && (me.data.locale ?? null) !== choice) {
        await api('/api/auth/me/locale', { method: 'PATCH', body: JSON.stringify({ locale: choice }) }).catch(() => {})
      }
      await qc.invalidateQueries()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONSENT_REQUIRED') void legal.refetch()
      setError(err instanceof ApiError ? err.message : t('legal.agreeFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="nd-ground flex min-h-full justify-center overflow-y-auto break-keep px-3 py-10">
      <div className="w-full max-w-lg">
        <div className="mb-6 flex flex-col items-center gap-2 px-2 text-center">
          <img src="/icon.svg" alt="" className="h-11 w-11" />
          <h1 className="text-xl font-semibold text-ink">{t('legal.consentTitle')}</h1>
          <p className="text-sm leading-relaxed text-sub">{t('legal.consentDesc')}</p>
          <InstanceBadge placement="auth" />
          <InstanceNotice placement="auth" />
        </div>

        <div className={AUTH_PANEL}>
          {legal.isLoading ? (
            <div className="flex justify-center py-6">
              <Spinner size={20} />
            </div>
          ) : !data ? (
            <Notice tone="danger">{t('legal.loadFailed')}</Notice>
          ) : (
            <ConsentItems
              legal={data}
              checked={checked}
              onToggle={(id, on) =>
                setChecked((prev) => {
                  const next = new Set(prev)
                  if (on) next.add(id)
                  else next.delete(id)
                  return next
                })
              }
              missingText={t('legal.missingContinue')}
            />
          )}

          {error && <Notice tone="danger">{error}</Notice>}

          <Button variant="primary" busy={busy} disabled={!ready} onClick={() => void agree()}>
            {t('legal.agree')}
          </Button>

          <div className="-mx-2 -mb-2 flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="quiet"
              disabled={logout.isPending}
              onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
            >
              {t('legal.signOut')}
            </Button>
            {ACCOUNT_DELETION_READY && (
              <Button variant="danger" aria-expanded={deleting} onClick={() => setDeleting((v) => !v)}>
                {t('legal.deleteAccount')}
              </Button>
            )}
          </div>
          {ACCOUNT_DELETION_READY && deleting && <AccountDeletionSlot onClose={() => setDeleting(false)} />}
        </div>

        <div className="mt-6 flex flex-col items-center gap-2">
          <LegalLinks />
          <LegalLanguageSelect />
        </div>
      </div>
    </main>
  )
}
