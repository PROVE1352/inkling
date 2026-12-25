import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { usePages } from '../api'
import { useLayout } from '../components/AppLayout'
import { HomeLists } from '../components/HomeLists'
import { NavButtons } from '../components/NavButtons'
import { consumeAppEntry, getLastPage, getPrefs } from '../lib/prefs'
import { recentPages } from '../lib/recentPages'
import { useNewPage } from '../lib/newPage'
import { ThemeToggle } from '../components/ThemeToggle'
import { Spinner } from '../components/Spinner'
import { FileTextIcon, MenuIcon, PlusIcon } from '../components/Icons'
import { useT } from '../i18n'
import { useIsGuest } from '../lib/useGuest'
import { useCreateSample, useOnboarding } from '../onboarding/api'
import { Checklist } from '../onboarding/Checklist'
import { homeOffersSample } from '../onboarding/firstSteps'

// No page selected: the pages edited last, what is due today and the Later list (HomeLists). In a workspace
// without pages, the empty state + New page button. A new account without a sample page here gets
// "Make a sample page to try things on" as the main button and New page beside it (docs/adr/2380-*).
export function WorkspaceHome() {
  const { wsId } = useParams()
  const navigate = useNavigate()
  const t = useT()
  const { onToggleSidebar } = useLayout()
  const { create: newPage, isPending } = useNewPage(wsId ?? '')
  const pages = usePages(wsId ?? '')
  // A guest has no top-level pages to make (docs/adr/1252-*): only the pages shared with them.
  const guest = useIsGuest(wsId)
  // Getting started card for new accounts (docs/adr/2380-*)
  const onboarding = useOnboarding()
  const offerSample = homeOffersSample(onboarding, wsId, guest)
  const sample = useCreateSample()
  const [sampleFailed, setSampleFailed] = useState(false)
  const makeSample = () => {
    if (!wsId) return
    setSampleFailed(false)
    sample.mutate(wsId, {
      onSuccess: (r) => navigate(`/w/${wsId}/p/${r.pageId}`),
      onError: () => setSampleFailed(true),
    })
  }

  // Setting "Page to open on launch: last" — jump to the last page only on first app entry (consumed once during render).
  // When Home is clicked again in the sidebar the entry is already consumed, so we stay on Home.
  const [isEntry] = useState(() => consumeAppEntry())
  const triedRef = useRef(false)
  useEffect(() => {
    if (!isEntry || triedRef.current || !wsId || !pages.data) return
    triedRef.current = true
    if (getPrefs().launchPage !== 'last') return
    const last = getLastPage(wsId)
    if (last && pages.data.some((p) => p.id === last && !p.deletedAt)) {
      navigate(`/w/${wsId}/p/${last}`, { replace: true })
    }
  }, [isEntry, wsId, pages.data, navigate])

  const recent = recentPages(pages.data, 8, true)

  const buttons = (
    <div className="flex flex-wrap items-center gap-2">
      {offerSample && (
        <button
          type="button"
          onClick={makeSample}
          disabled={sample.isPending}
          title={t('getStarted.sampleHint')}
          data-testid="home-sample-create"
          className="flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:opacity-90 disabled:opacity-60"
        >
          {sample.isPending && <Spinner size={16} className="border-white/40 border-t-white" />}
          {t('getStarted.sampleCreate')}
        </button>
      )}
      <button
        type="button"
        onClick={newPage}
        disabled={isPending}
        data-onboarding="new-page"
        className={
          offerSample
            ? 'flex items-center gap-2 rounded-md border border-line px-4 py-2 text-sm font-medium text-ink transition-colors duration-150 hover:bg-hover disabled:opacity-60'
            : 'flex items-center gap-2 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:opacity-90 disabled:opacity-60'
        }
      >
        {isPending ? (
          <Spinner size={16} className={offerSample ? undefined : 'border-white/40 border-t-white'} />
        ) : (
          <PlusIcon size={16} />
        )}
        {t('home.newPage')}
      </button>
    </div>
  )
  const below = (
    <>
      {sampleFailed && <p className="text-xs text-red-600">{t('getStarted.sampleFailed')}</p>}
      {!guest && wsId && onboarding?.checklist.show && (
        <div className="mt-4 flex w-full justify-center">
          <Checklist wsId={wsId} dto={onboarding} variant="home" />
        </div>
      )}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="nd-bar flex h-12 shrink-0 items-center gap-2 pl-3 pr-14">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={t('home.toggleSidebar')}
          className="rounded-md p-1.5 text-sub transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <MenuIcon size={18} />
        </button>
        <NavButtons />
        <span className="flex-1" />
        <ThemeToggle />
      </header>

      {pages.isLoading ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner size={20} />
        </div>
      ) : wsId && recent.length > 0 ? (
        <div className="nd-under-bar min-h-0 flex-1 overflow-y-auto">
          <div className="nd-enter mx-auto max-w-2xl px-3 py-6 sm:px-6 sm:py-10">
            {!guest && <div className="mb-6 px-2">{buttons}</div>}
            <HomeLists wsId={wsId} recent={recent} />
            {below}
          </div>
        </div>
      ) : (
        <div className="nd-under-bar flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-4 overflow-y-auto px-6 py-6 text-center">
          <div className="text-sub">
            <FileTextIcon size={40} />
          </div>
          <div>
            <p className="text-base font-medium text-ink">{t('home.emptyTitle')}</p>
            <p className="mt-1 text-sm text-sub">
              {offerSample ? (
                t('getStarted.homeSampleHint')
              ) : (
                <>
                  {/* the sidebar is not on screen below md: point at the menu button instead of "the left" */}
                  <span className="hidden md:inline">{t('home.emptyHint')}</span>
                  <span className="md:hidden">{t('getStarted.homeHintNarrow')}</span>
                </>
              )}
            </p>
          </div>
          {guest ? <p className="text-sm text-sub">{t('guest.homeHint')}</p> : buttons}
          {below}
        </div>
      )}
    </div>
  )
}
