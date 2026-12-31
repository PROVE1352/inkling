import { Link, Navigate } from 'react-router'
import { useAuthMode, useMe } from '../../api'
import { useLocale, useT } from '../../i18n'
import { LOCALE_NAMES } from '../../i18n/names'
import { FullScreenSpinner, Spinner } from '../Spinner'
import { InstanceBadge } from '../InstanceBadge'
import { Markdown } from './LegalMarkdown'
import { LegalLanguageSelect, LegalLinks } from './LegalLinks'
import { useLegalDoc, useLegalMode, type LegalDocName } from './legalApi'
import { ArrowLeftIcon } from '../Icons'
import { buttonClass } from '../ui/Button'
import { Notice } from '../ui/Notice'

/**
 * /terms and /privacy (docs/adr/2519-*): this server's documents, readable without signing in, drawn
 * from Markdown without any HTML. Without LEGAL_DIR, or for a document the server does not have, the
 * address goes home like any unknown one.
 */
export function LegalDocPage({ doc }: { doc: LegalDocName }) {
  const t = useT()
  const locale = useLocale()
  const authMode = useAuthMode()
  const mode = useLegalMode()
  const has = !!mode?.docs.includes(doc)
  const q = useLegalDoc(doc, has)
  const me = useMe()

  if (authMode.isLoading) return <FullScreenSpinner />
  if (!has) return <Navigate to="/" replace />

  const back = me.data ? '/' : '/login'
  return (
    <div className="nd-ground min-h-full px-3 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-3xl min-w-0">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <img src="/icon.svg" alt="" className="h-7 w-7" />
            <span className="text-sm font-semibold text-ink">Inkling</span>
            <InstanceBadge placement="auth" />
          </div>
          <Link to={back} className={buttonClass('quiet', 'sm')}>
            <ArrowLeftIcon size={14} /> {t('legal.back')}
          </Link>
        </header>

        <article className="nd-panel p-5! sm:p-8!" data-testid="legal-doc" lang={q.data?.locale}>
          {q.isLoading ? (
            <div className="flex justify-center py-10">
              <Spinner size={20} />
            </div>
          ) : !q.data ? (
            <Notice tone="danger">{t('legal.loadFailed')}</Notice>
          ) : (
            <>
              {q.data.locale !== locale && (
                <div className="mb-4">
                  <Notice>{t('legal.onlyIn', { language: LOCALE_NAMES[q.data.locale] })}</Notice>
                </div>
              )}
              <Markdown source={q.data.markdown} />
              <p className="mt-8 text-xs text-sub">{t('legal.version', { version: q.data.version })}</p>
            </>
          )}
        </article>

        <footer className="mt-6 flex flex-col items-center gap-3">
          <LegalLinks />
          <LegalLanguageSelect />
        </footer>
      </div>
    </div>
  )
}

export function TermsPage() {
  return <LegalDocPage doc="terms" />
}

export function PrivacyPage() {
  return <LegalDocPage doc="privacy" />
}
