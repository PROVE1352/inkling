import { lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router'
import { AppLayout } from './components/AppLayout'
import { RequireAuth } from './components/RequireAuth'
import { PushSync } from './components/PushSync'
import { FullScreenSpinner, Spinner } from './components/Spinner'
import { Home } from './pages/Home'
import { Login } from './pages/Login'
import { SettingsWindow } from './components/SettingsWindow'
import { lowerIds } from './lib/idCase'
import { reloadOnceForStaleChunk } from './lib/pwa'
import { useSettingsBehind, useWide } from './lib/settingsWindow'
import { ConsentGate } from './components/legal/ConsentGate'

// Route-level code splitting (docs/adr/0704-route-and-feature-code-splitting.md).
// The entry chunk holds the shell (router, React Query, AppLayout/sidebar) and the login page;
// every other page — including the BlockNote editor behind PageView — is its own chunk.
function lazyNamed<K extends string>(
  load: () => Promise<Record<K, ComponentType<object>>>,
  name: K,
) {
  return lazy(() =>
    load().then(
      (m) => ({ default: m[name] }),
      // chunk of a previous deploy gone → reload once (lib/pwa.ts)
      (err: unknown) => reloadOnceForStaleChunk(err),
    ),
  )
}

const loadPageView = () => import('./pages/PageView')
const PageView = lazyNamed(loadPageView, 'PageView')
const Admin = lazyNamed(() => import('./pages/Admin'), 'Admin')
const ActivityView = lazyNamed(() => import('./pages/ActivityView'), 'ActivityView')
// Team agents board (docs/adr/1862-*)
const AgentTimelineView = lazyNamed(() => import('./pages/AgentTimelineView'), 'AgentTimelineView')
const TeamAgentsView = lazyNamed(() => import('./pages/TeamAgentsView'), 'TeamAgentsView')
const DueView = lazyNamed(() => import('./pages/DueView'), 'DueView')
const LaterView = lazyNamed(() => import('./pages/LaterView'), 'LaterView')
const ThreadsView = lazyNamed(() => import('./pages/ThreadsView'), 'ThreadsView')
const GlobalCalendar = lazyNamed(() => import('./pages/GlobalCalendar'), 'GlobalCalendar')
const GraphView = lazyNamed(() => import('./pages/GraphView'), 'GraphView')
const JoinWorkspace = lazyNamed(() => import('./pages/JoinWorkspace'), 'JoinWorkspace')
const ConnectAi = lazyNamed(() => import('./pages/ConnectAi'), 'ConnectAi')
const PageInvite = lazyNamed(() => import('./pages/PageInvite'), 'PageInvite')
const OAuthAuthorize = lazyNamed(() => import('./pages/OAuthAuthorize'), 'OAuthAuthorize')
const Connections = lazyNamed(() => import('./pages/Connections'), 'Connections')
const Register = lazyNamed(() => import('./pages/Register'), 'Register')
const ResetPassword = lazyNamed(() => import('./pages/ResetPassword'), 'ResetPassword')
const VerifyEmail = lazyNamed(() => import('./pages/VerifyEmail'), 'VerifyEmail')
const ServerTest = lazyNamed(() => import('./pages/ServerTest'), 'ServerTest')
const Settings = lazyNamed(() => import('./pages/Settings'), 'Settings')
const PublicView = lazyNamed(() => import('./pages/PublicView'), 'PublicView')
const PublicForm = lazyNamed(() => import('./pages/PublicForm'), 'PublicForm')
const TagsView = lazyNamed(() => import('./pages/TagsView'), 'TagsView')
const SharedView = lazyNamed(() => import('./pages/SharedView'), 'SharedView')
const WorkspaceHome = lazyNamed(() => import('./pages/WorkspaceHome'), 'WorkspaceHome')
const WorkspaceSettings = lazyNamed(() => import('./pages/WorkspaceSettings'), 'WorkspaceSettings')
const SlackLink = lazyNamed(() => import('./pages/SlackLink'), 'SlackLink')
const Quick = lazyNamed(() => import('./pages/Quick'), 'Quick')
const Clip = lazyNamed(() => import('./pages/Clip'), 'Clip')
// this server's terms and privacy policy (LEGAL_DIR, docs/adr/2519-*)
const TermsPage = lazyNamed(() => import('./components/legal/LegalDocPage'), 'TermsPage')
const PrivacyPage = lazyNamed(() => import('./components/legal/LegalDocPage'), 'PrivacyPage')

/** Full-screen fallback for top-level routes. */
function Page({ children }: { children: ReactNode }) {
  return <Suspense fallback={<FullScreenSpinner />}>{children}</Suspense>
}

/** In-layout fallback: the sidebar stays put while the page chunk loads. */
function Pane({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full w-full items-center justify-center">
          <Spinner size={24} />
        </div>
      }
    >
      {children}
    </Suspense>
  )
}

// Once the shell is up, fetch the editor chunk in the background — it is the next screen for
// almost every session (the service worker precaches it too, this covers the first visit).
function usePrefetchEditor() {
  useEffect(() => {
    const ric =
      (window as unknown as { requestIdleCallback?: (cb: () => void) => number })
        .requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 1500))
    ric(() => {
      void loadPageView().catch(() => {})
    })
  }, [])
}

export function App() {
  usePrefetchEditor()
  const location = useLocation()
  // on a wide window the settings stand over the page they were opened from (docs/adr/2947-*)
  const settings = useSettingsBehind(useWide())
  const pathname = lowerIds(location.pathname)
  if (pathname !== location.pathname) return <Navigate to={{ pathname, search: location.search, hash: location.hash }} state={location.state} replace />
  return (
    <ConsentGate>
    <Routes location={settings?.behind ?? location}>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Page><Register /></Page>} />
      <Route path="/signup" element={<Page><Register /></Page>} />
      {/* first-admin setup link from the server log (docs/adr/2160-*) */}
      <Route path="/setup" element={<Page><Register /></Page>} />
      <Route path="/reset" element={<Page><ResetPassword /></Page>} />
      <Route path="/verify" element={<Page><VerifyEmail /></Page>} />
      <Route path="/server-test" element={<Page><ServerTest /></Page>} />
      <Route path="/terms" element={<Page><TermsPage /></Page>} />
      <Route path="/privacy" element={<Page><PrivacyPage /></Page>} />
      <Route path="/join/:code" element={<Page><JoinWorkspace /></Page>} />
      {/* which AI do you use, right after the link above (docs/adr/3270-*); signs in with next= itself, for the link taken to a computer */}
      <Route path="/w/:wsId/connect-ai" element={<Page><ConnectAi /></Page>} />
      {/* Invitation to one page tree as a guest (docs/adr/1253-*); sends signed-out visitors to /login?next= */}
      <Route path="/invite/page/:token" element={<Page><PageInvite /></Page>} />
      {/* Public read-only viewer — outside RequireAuth/AppLayout (no sign-in needed) */}
      <Route path="/s/:token" element={<Page><PublicView /></Page>} />
      <Route path="/s/:token/p/:ref" element={<Page><PublicView /></Page>} />
      {/* public form view (docs/adr/1821-*) */}
      <Route path="/f/:token" element={<Page><PublicForm /></Page>} />
      {/* MCP connector OAuth consent screen — redirects to /login?next= itself when signed out */}
      <Route path="/oauth/authorize" element={<Page><OAuthAuthorize /></Page>} />
      {/* Slack account link (#code=… fragment); sends signed-out visitors to /login?next= itself */}
      <Route path="/slack/link" element={<Page><SlackLink /></Page>} />
      {/* Web clipper and share target (docs/adr/2263-*); sends signed-out visitors to /login?next= itself */}
      <Route path="/clip" element={<Page><Clip /></Page>} />
      <Route
        path="/settings/connections"
        element={
          <RequireAuth>
            <Page>
              <Connections />
            </Page>
          </RequireAuth>
        }
      />
      {/* a quick note alone: the shortcut of the installed app (docs/adr/3043-*) */}
      <Route path="/quick" element={<RequireAuth><Page><Quick /></Page></RequireAuth>} />
      <Route path="/" element={<Home />} />
      <Route
        path="/w/:wsId"
        element={
          <RequireAuth>
            <PushSync />
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Pane><WorkspaceHome /></Pane>} />
        <Route path="admin" element={<Pane><Admin /></Pane>} />
        <Route path="activity" element={<Pane><ActivityView /></Pane>} />
        <Route path="team-agents" element={<Pane><TeamAgentsView /></Pane>} />
        <Route path="team-agents/:userId" element={<Pane><AgentTimelineView /></Pane>} />
        <Route path="calendar" element={<Pane><GlobalCalendar /></Pane>} />
        <Route path="due" element={<Pane><DueView /></Pane>} />
        <Route path="later" element={<Pane><LaterView /></Pane>} />
        <Route path="threads" element={<Pane><ThreadsView /></Pane>} />
        <Route path="graph" element={<Pane><GraphView /></Pane>} />
        <Route path="settings" element={<Pane><Settings /></Pane>} />
        <Route path="workspace-settings" element={<Pane><WorkspaceSettings /></Pane>} />
        <Route path="shared" element={<Pane><SharedView /></Pane>} />
        <Route path="tags" element={<Pane><TagsView /></Pane>} />
        <Route path="tags/:tag" element={<Pane><TagsView /></Pane>} />
        <Route path="p/:pageId" element={<Pane><PageView /></Pane>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    {settings && (
      <Routes>
        <Route
          path="/w/:wsId/*"
          element={
            <RequireAuth>
              <SettingsWindow wsId={settings.wsId} screen={settings.screen} onClose={settings.close}>
                {settings.screen === 'settings' ? <Settings /> : settings.screen === 'admin' ? <Admin /> : <WorkspaceSettings />}
              </SettingsWindow>
            </RequireAuth>
          }
        />
      </Routes>
    )}
    </ConsentGate>
  )
}
