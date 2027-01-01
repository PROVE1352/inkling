import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useDue, usePages, useWorkspaces } from '../api'
import { useLayout } from '../components/AppLayout'
import { HomeLists } from '../components/HomeLists'
import { HomeWeek } from '../components/HomeWeek'
import { useHome } from '../homeApi'
import { consumeAppEntry, getLastPage, getPrefs } from '../lib/prefs'
import { recentPages } from '../lib/recentPages'
import { useNewPage } from '../lib/newPage'
import { Spinner } from '../components/Spinner'
import { FileTextIcon, PlugIcon, PlusIcon, SearchIcon, TemplateIcon } from '../components/Icons'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, buttonClass } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { useT } from '../i18n'
import { useIsGuest } from '../lib/useGuest'
import { useCreateSample, useOnboarding } from '../onboarding/api'
import { Checklist } from '../onboarding/Checklist'
import { AI_CONNECT_PATH, homeOffersSample } from '../onboarding/firstSteps'

/** How long the lists wait for what stands above them: a list that is there already is not pushed down a moment later. */
const TOGETHER_MS = 800

/** True once `settled`, or after TOGETHER_MS: an answer that is late, or never comes, does not keep the rest away. Starts anew for each `key`. */
function useTogether(key: string | undefined, settled: boolean): boolean {
  const [late, setLate] = useState<string>()
  useEffect(() => {
    if (!key || settled) return
    const timer = window.setTimeout(() => setLate(key), TOGETHER_MS)
    return () => window.clearTimeout(timer)
  }, [key, settled])
  return settled || (!!key && late === key)
}

// No page selected (docs/adr/3233-*): search and new page beside the name, what is due this week, what waits for the reader, what AIs are at work on, the
// pages edited last and the Later list. In a workspace without pages, the empty state + New page button. A new account without a sample page here gets
// "Make a sample page to try things on" as the main button and New page beside it (docs/adr/2380-*).
export function WorkspaceHome() {
  const { wsId } = useParams()
  const navigate = useNavigate()
  const t = useT()
  const { openSearch } = useLayout()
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

  // asked for at once, next to the list of pages
  const due = useDue(wsId ?? '')
  const home = useHome(wsId ?? '')
  const ready = useTogether(wsId, !due.isLoading && !home.isLoading)

  // a trial account (docs/adr/3260-*): what it started with is marked as an example, and the way to an AI of one's own stands beside it
  const trial = home.data?.trial
  const connect = !!trial && !trial.connected
  // on a phone there is room for one of the three beside the name; the other two are in the sidebar as well
  const beside = connect ? 'max-sm:hidden' : ''

  const workspace = useWorkspaces().data?.find((w) => w.id === wsId)
  const below = (
    <>
      {sampleFailed && <Notice tone="danger">{t('getStarted.sampleFailed')}</Notice>}
      {!guest && wsId && onboarding?.checklist.show && !trial?.example && (
        <div className="flex w-full justify-center">
          <Checklist wsId={wsId} dto={onboarding} variant="home" />
        </div>
      )}
    </>
  )

  const some = recentPages(pages.data, 1, true).length > 0
  return (
    <Screen
      width="lg"
      over
      title={
        workspace && (
          <>
            <WorkspaceAvatar name={workspace.name} icon={workspace.icon} size={24} />
            <span className="truncate">{workspace.name}</span>
            {trial?.example && (
              <span className="shrink-0 rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium text-sub" data-testid="home-example">
                {t('home.example')}
              </span>
            )}
          </>
        )
      }
      actions={
        <>
          {some && !guest && (
            <>
              <Button onClick={() => openSearch()} icon={<SearchIcon size={16} />} aria-label={t('home.search')} title={t('home.search')} data-testid="home-search" className={beside}>
                <span className="hidden sm:inline">{t('home.search')}</span>
              </Button>
              <Button onClick={newPage} busy={isPending} icon={<PlusIcon size={16} />} aria-label={t('home.newPage')} title={t('home.newPage')} data-onboarding="new-page" className={beside}>
                <span className="hidden sm:inline">{t('home.newPage')}</span>
              </Button>
            </>
          )}
          {connect && (
            <Link to={AI_CONNECT_PATH} className={buttonClass()} data-testid="home-connect">
              <PlugIcon size={16} />
              {t('home.connect')}
            </Link>
          )}
        </>
      }
    >
      {pages.isLoading || !ready ? (
        <div className="flex justify-center py-12">
          <Spinner size={20} />
        </div>
      ) : wsId && some ? (
        <div className="@container flex flex-col gap-6">
          {offerSample && (
            <button type="button" onClick={makeSample} disabled={sample.isPending} title={t('getStarted.sampleHint')} data-testid="home-sample-create" className="nd-tile">
              {sample.isPending ? <Spinner size={16} /> : <TemplateIcon size={17} className="shrink-0 text-sub" />}
              <span className="truncate">{t('getStarted.sampleCreate')}</span>
            </button>
          )}
          <HomeWeek wsId={wsId} due={due.data} />
          <HomeLists wsId={wsId} pages={pages.data ?? []} home={home.data} retry={home.isError || home.isPaused ? () => void home.refetch() : undefined} />
          {below}
        </div>
      ) : (
        <>
          <EmptyState
            icon={<FileTextIcon size={20} />}
            title={t('home.emptyTitle')}
            hint={offerSample ? t('getStarted.homeSampleHint') : undefined}
            action={
              !guest && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {offerSample && (
                    <Button variant="primary" busy={sample.isPending} onClick={makeSample} title={t('getStarted.sampleHint')} data-testid="home-sample-create">
                      {t('getStarted.sampleCreate')}
                    </Button>
                  )}
                  <Button variant={offerSample ? 'default' : 'primary'} busy={isPending} onClick={newPage} data-onboarding="new-page" icon={<PlusIcon size={16} />}>
                    {t('home.newPage')}
                  </Button>
                </div>
              )
            }
          />
          {below}
        </>
      )}
    </Screen>
  )
}
