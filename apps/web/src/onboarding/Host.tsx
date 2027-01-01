import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useMe, useWorkspaces } from '../api'
import { useT } from '../i18n'
import { toast } from '../lib/toast'
import { markAgentNoticeShown, useAgentNotice } from './agentNotice'
import { isStandalone } from '../lib/platform'
import { isOfflineEnabled } from '../lib/offline/runtime'
import { INTRO_EVENT, noteOnboarding, useOnboarding, useUpdateOnboarding } from './api'
import { SCREEN_FAILED_EVENT } from '../components/AppErrorBoundary'

// Mounted once in the app layout (docs/adr/2380-*, 2382-*): plays the intro for a new account the
// first time, or when asked (Settings, the card), and records the few things only the browser sees.
//
// The intro is its own chunk under assets/lazy/ (not precached). It is fetched with a plain
// import(): when that fails (offline before it was ever cached) the intro is skipped quietly and
// stays "not seen", instead of the stale-chunk reload the route chunks do.

type IntroProps = { onClose: (finished: boolean) => void; wsId: string }
let introModule: Promise<ComponentType<IntroProps> | null> | null = null
const loadIntro = () =>
  (introModule ??= import('./intro/IntroOverlay').then(
    (m) => m.IntroOverlay as ComponentType<IntroProps>,
    () => {
      introModule = null
      return null
    },
  ))

/** The focus is in the editor or a text field: the person is writing. */
function typingSomewhere(): boolean {
  const el = document.activeElement as HTMLElement | null
  if (!el || el === document.body) return false
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT'
}

export function OnboardingHost({ wsId }: { wsId: string }) {
  const dto = useOnboarding()
  const update = useUpdateOnboarding()
  const workspaces = useWorkspaces()
  const { pathname } = useLocation()
  const [Intro, setIntro] = useState<ComponentType<IntroProps> | null>(null)
  const autoTried = useRef(false)
  const [recheck, setRecheck] = useState(0)
  const auto = useRef(false)

  const open = useCallback((isAuto: boolean) => {
    auto.current = isAuto
    void loadIntro().then((C) => {
      // the screen failed while the intro was loading: try again on the next screen
      if (isAuto && document.querySelector('[data-testid="app-crash"]')) {
        autoTried.current = false
        return
      }
      if (C) setIntro(() => C)
    })
  }, [])

  // Play it by itself once per page load when the server says so (a new account, or an existing one
  // on a server with ONBOARDING_EXISTING_USERS=once). Never over someone typing: while a text field
  // or the editor has the focus it waits for the next screen change (or the window regaining focus).
  // The same wait while the crash notice is showing.
  useEffect(() => {
    if (!dto?.intro || autoTried.current) return
    if (typingSomewhere()) return
    // nor over the "could not show this screen" notice (docs/adr/2324-*): wait for the next screen
    if (document.querySelector('[data-testid="app-crash"]')) return
    autoTried.current = true
    open(true)
  }, [dto?.intro, open, pathname, recheck])

  // While it waits: look again when the window comes back to the front.
  useEffect(() => {
    if (!dto?.intro || autoTried.current) return
    const again = () => setRecheck((n) => n + 1)
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [dto?.intro])

  // The screen failed after the intro opened by itself (docs/adr/2324-*): close it without marking it
  // seen; it opens again on the next screen.
  useEffect(() => {
    const onFailed = () => {
      if (!auto.current) return
      autoTried.current = false
      setIntro(null)
    }
    window.addEventListener(SCREEN_FAILED_EVENT, onFailed)
    return () => window.removeEventListener(SCREEN_FAILED_EVENT, onFailed)
  }, [])

  useEffect(() => {
    const onAsk = () => open(false)
    window.addEventListener(INTRO_EVENT, onAsk)
    return () => window.removeEventListener(INTRO_EVENT, onAsk)
  }, [open])

  // "Look around the team workspace": a page opened in a workspace the person does not own.
  useEffect(() => {
    if (!dto || !/\/p\/[^/]+$/.test(pathname)) return
    const role = workspaces.data?.find((w) => w.id === wsId)?.role
    if (role && role !== 'owner' && role !== 'guest') noteOnboarding('explore')
  }, [dto, pathname, wsId, workspaces.data])

  // "Install the app or turn on offline": running as the installed app, or offline copies on.
  useEffect(() => {
    if (dto && (isStandalone() || isOfflineEnabled())) noteOnboarding('install')
  }, [dto, pathname])

  // The person's agent connected while the app was open (docs/adr/2390-*): say so once, with what to
  // ask it, and a way to the team agents board.
  const t = useT()
  const navigate = useNavigate()
  const agentNotice = useAgentNotice()
  const trial = !!useMe().data?.trial
  useEffect(() => {
    if (!agentNotice.due || agentNotice.shown || !wsId) return
    markAgentNoticeShown()
    toast({
      message: t(trial ? 'mcpSetup.connectedTrial' : 'mcpSetup.connected'),
      actionLabel: t('teamAgents.title'),
      onAction: () => navigate(`/w/${wsId}/team-agents`),
      duration: 12_000,
      wrap: true,
    })
  }, [agentNotice, wsId, t, navigate, trial])

  if (!Intro) return null
  return (
    <Intro
      wsId={wsId}
      onClose={() => {
        setIntro(null)
        // closing it (skipped or watched) counts as seen on every device
        if (dto?.intro || auto.current) update.mutate({ introSeen: true })
      }}
    />
  )
}
