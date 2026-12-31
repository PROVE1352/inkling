import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { usePages, useWorkspaces } from '../api'
import { useLayout } from '../components/AppLayout'
import { HomeLists } from '../components/HomeLists'
import { consumeAppEntry, getLastPage, getPrefs } from '../lib/prefs'
import { recentPages } from '../lib/recentPages'
import { useNewPage } from '../lib/newPage'
import { Spinner } from '../components/Spinner'
import { FileTextIcon, PlusIcon, SearchIcon, TemplateIcon } from '../components/Icons'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Notice } from '../components/ui/Notice'
import { Screen } from '../components/ui/Screen'
import { useT } from '../i18n'
import { useIsGuest } from '../lib/useGuest'
import { useCreateSample, useOnboarding } from '../onboarding/api'
import { Checklist } from '../onboarding/Checklist'
import { homeOffersSample } from '../onboarding/firstSteps'

// No page selected: new page and search, then what is due today, the pages edited last and the Later list (HomeLists). In a workspace
// without pages, the empty state + New page button. A new account without a sample page here gets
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

  const recent = recentPages(pages.data, 8, true)

  const workspace = useWorkspaces().data?.find((w) => w.id === wsId)
  const below = (
    <>
      {sampleFailed && <Notice tone="danger">{t('getStarted.sampleFailed')}</Notice>}
      {!guest && wsId && onboarding?.checklist.show && (
        <div className="flex w-full justify-center">
          <Checklist wsId={wsId} dto={onboarding} variant="home" />
        </div>
      )}
    </>
  )

  return (
    <Screen
      title={
        workspace && (
          <>
            <WorkspaceAvatar name={workspace.name} icon={workspace.icon} size={24} />
            <span className="truncate">{workspace.name}</span>
          </>
        )
      }
    >
      {pages.isLoading ? (
        <div className="flex justify-center py-12">
          <Spinner size={20} />
        </div>
      ) : wsId && recent.length > 0 ? (
        <>
          {!guest && (
            <div className="grid grid-cols-2 gap-2">
              {offerSample && (
                <button
                  type="button"
                  onClick={makeSample}
                  disabled={sample.isPending}
                  title={t('getStarted.sampleHint')}
                  data-testid="home-sample-create"
                  className="nd-tile col-span-2"
                >
                  {sample.isPending ? <Spinner size={16} /> : <TemplateIcon size={17} className="shrink-0 text-sub" />}
                  <span className="truncate">{t('getStarted.sampleCreate')}</span>
                </button>
              )}
              <button type="button" onClick={newPage} disabled={isPending} data-onboarding="new-page" className="nd-tile">
                {isPending ? <Spinner size={16} /> : <PlusIcon size={17} className="shrink-0 text-sub" />}
                <span className="truncate">{t('home.newPage')}</span>
              </button>
              <button type="button" onClick={() => openSearch()} className="nd-tile">
                <SearchIcon size={17} className="shrink-0 text-sub" />
                <span className="truncate">{t('home.search')}</span>
              </button>
            </div>
          )}
          <HomeLists wsId={wsId} recent={recent} />
          {below}
        </>
      ) : (
        <>
          <EmptyState
            icon={<FileTextIcon size={20} />}
            title={t('home.emptyTitle')}
            hint={
              guest ? (
                t('guest.homeHint')
              ) : offerSample ? (
                t('getStarted.homeSampleHint')
              ) : (
                t('home.emptyHint')
              )
            }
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
