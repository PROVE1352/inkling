import { FeatureOn } from '../components/quota/FeatureOn'
import { useState, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { ShortcutSettings } from '../components/ShortcutSettings'
import { SettingsFrame } from '../components/SettingsFrame'
import { useWide } from '../lib/settingsWindow'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, buttonClass } from '../components/ui/Button'
import { Input, Segmented } from '../components/ui/Field'
import { Notice } from '../components/ui/Notice'
import { Slider } from '../components/ui/Slider'
import {
  BellIcon,
  ContrastIcon,
  DownloadIcon,
  EditIcon,
  ExternalLinkIcon,
  FileTextIcon,
  InfoIcon,
  KeyboardIcon,
  LockIcon,
  PanelLeftIcon,
  PlugIcon,
  RestoreIcon,
  UserIcon,
} from '../components/Icons'
import { isMac } from '../lib/platform'
import { PERSONAL_ROWS } from '../lib/settingsIndex'
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, type SettingsSectionId } from '../lib/settingsPlaces'
import { PLATFORM, shortcutLabel } from '../lib/shortcuts'
import { formatKey } from '../lib/shortcuts/keys'
import {
  DEFAULT_PREFS,
  LINE_WIDTH_DEFAULT,
  LINE_WIDTH_FULL,
  LINE_WIDTH_MAX,
  LINE_WIDTH_MIN,
  ZOOM_MAX,
  ZOOM_MIN,
  setPref,
  usePrefs,
  type LaunchPage,
  type NewPageLocation,
} from '../lib/prefs'
import { setTheme, useTheme, type Theme } from '../lib/theme'
import { ApiError, useAuthMode, useChangePassword, useMe, useResendVerification } from '../api'
import { IcalSettings } from '../components/IcalSettings'
import { WebClipperSettings } from '../components/WebClipperSettings'
import { TwoFactorSettings } from '../components/TwoFactorSettings'
import { NotificationSettings } from '../components/NotificationSettings'
import { PushSettings } from '../components/PushSettings'
import { SidebarSettings } from '../components/SidebarSettings'
import { WorkspaceListSettings } from '../components/WorkspaceOrganizer'
import { VersionInfo } from '../components/VersionInfo'
import { LegalSettingsRows } from '../components/legal/LegalLinks'
import { DeletedWorkspacesList } from '../components/WorkspaceDanger'
import { LanguageSelect } from '../components/LanguageSelect'
import { getLocale, useT, type TKey } from '../i18n'
import { delegatedDisplayName } from './Login'
import { Group, Row, ROW_BUTTON, Select, SettingsFlat, Toggle } from '../components/SettingsRows'
import { OfflineSettings } from '../lib/offline/OfflineSettings'
import { StatusControl } from '../components/MemberStatus'
import { DeleteAccount } from '../components/account/DeleteAccount'
import { LinkedLogins } from '../components/account/LinkedLogins'
import { OnboardingSettings } from '../onboarding/OnboardingSettings'

// Settings (/w/:wsId/settings): a window over the page with a list of sections on the left and the chosen section on
// the right (docs/adr/2947-*; on a phone the list is its own screen and a section opens over it). The section lives in the
// URL hash (#account, #sidebar…) so links such as the sidebar's "Customize sidebar…" open it directly.
// Rows saved in this browser only (lib/prefs) carry a "This device" tag; everything else is on the account.
// Changes apply immediately.

const REPO_URL = 'https://github.com/PROVE1352/inkling'

const isSectionId = (v: string): v is SettingsSectionId => SETTINGS_SECTIONS.some((x) => x.id === v)

const SECTION_ICONS: Record<SettingsSectionId, (size: number) => ReactNode> = {
  account: (s) => <UserIcon size={s} />,
  security: (s) => <LockIcon size={s} />,
  notifications: (s) => <BellIcon size={s} />,
  editor: (s) => <EditIcon size={s} />,
  sidebar: (s) => <PanelLeftIcon size={s} />,
  files: (s) => <FileTextIcon size={s} />,
  appearance: (s) => <ContrastIcon size={s} />,
  connections: (s) => <PlugIcon size={s} />,
  shortcuts: (s) => <KeyboardIcon size={s} />,
  offline: (s) => <DownloadIcon size={s} />,
  about: (s) => <InfoIcon size={s} />,
}

const btn = ROW_BUTTON
const iconBtn = 'nd-icon-btn nd-tap disabled:invisible'

/** Account: email verification status and changing your own password. */
function AccountGroup() {
  const t = useT()
  const me = useMe()
  const mode = useAuthMode()
  const change = useChangePassword()
  const resend = useResendVerification()
  const [cur, setCur] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const user = me.data
  if (!user) return null
  // Accounts whose password lives elsewhere: delegated sign-in, or created by OpenID Connect sign-in.
  // Same rule for both: no password fields here, just where to go (docs/adr/1161-*).
  const delegated = user.origin === 'delegated' || user.origin === 'oidc'
  const delegatedName =
    user.origin === 'oidc'
      ? (mode.data?.oidc?.name ?? user.logins?.[0]?.name ?? 'SSO')
      : delegatedDisplayName(mode.data?.delegatedName)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setMsg(null)
    if (pw.length < 8) return setMsg({ text: t('reset.newPasswordTooShort'), error: true })
    if (pw !== pw2) return setMsg({ text: t('reset.mismatch'), error: true })
    change.mutate(
      { currentPassword: cur, newPassword: pw },
      {
        onSuccess: () => {
          setCur('')
          setPw('')
          setPw2('')
          setOpen(false)
          setMsg({ text: t('settings.passwordChanged') })
        },
        onError: (err) =>
          setMsg({ text: err instanceof ApiError ? err.message : t('settings.changeFailed'), error: true }),
      },
    )
  }

  const signInNote = delegated
    ? t('settings.delegatedAccount', { name: delegatedName })
    : mode.data?.loginId === 'username'
      ? t('accountLifecycle.signInIdDesc')
      : mode.data?.mailEnabled && user.emailVerified
        ? t('settings.emailVerified')
        : null
  // Who I am first, then how I sign in. What is rarely done opens from a button; deleting stands at the very end of
  // the section (SectionBody).
  return (
    <>
      <Group title={t('settings.account')}>
        {/* who I am, and what of it can be changed here: the status for the people in my workspaces (docs/adr/1845-*) */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3" data-row={t('status.title')} data-testid="my-account">
          <WorkspaceAvatar name={user.name} size={56} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-lg font-semibold leading-6 text-ink">{user.name}</div>
            <div className="truncate text-[0.8125rem] leading-5 text-sub">{user.email}</div>
            {signInNote && <div className="text-[0.8125rem] leading-5 text-sub">{signInNote}</div>}
          </div>
          <StatusControl />
        </div>
        {!delegated && mode.data?.mailEnabled && mode.data.loginId !== 'username' && !user.emailVerified && (
          <Row title={t('settings.emailNotVerified')} desc={verifyMsg ?? undefined}>
            <Button
              size="sm"
              busy={resend.isPending}
              onClick={() =>
                resend.mutate(undefined, {
                  onSuccess: (r) =>
                    setVerifyMsg(r.alreadyVerified ? t('emailVerify.already') : t('settings.verifySent')),
                  onError: (err) =>
                    setVerifyMsg(err instanceof ApiError ? err.message : t('auth.mailFailed')),
                })
              }
            >
              {t('login.resendVerify')}
            </Button>
          </Row>
        )}
      </Group>
      <Group title={t('settings.signIn')}>
        {delegated ? (
          // The password belongs to the external service: nothing to fill in here, just where to go.
          <Row title={t('settings.passwordRow')} desc={t('settings.delegatedPassword', { name: delegatedName })} />
        ) : (
          <>
            {/* only while the password is the one an admin issued */}
            {user.passwordTemporary && !open && (
              <div className="px-2 pb-1 pt-1.5">
                <Notice tone="warn">{t('settings.passwordTemporary')}</Notice>
              </div>
            )}
            <Row
              title={t('settings.passwordRow')}
              help={mode.data && !mode.data.mailEnabled ? t('settings.passwordNoMail') : undefined}
              desc={!open && msg && !msg.error ? <span role="status" className="text-emerald-600">{msg.text}</span> : t('settings.passwordRowHint')}
            >
              {!open && (
                <Button
                  size="sm"
                  data-testid="password-open"
                  onClick={() => {
                    setMsg(null)
                    setOpen(true)
                  }}
                >
                  {t('settings.change')}
                </Button>
              )}
            </Row>
            {open && (
              <form onSubmit={submit} className="px-4 pb-3 pt-1">
                <fieldset disabled={change.isPending} className="grid gap-2 sm:grid-cols-3">
                  <Input
                    type="password"
                    autoFocus
                    value={cur}
                    onChange={(e) => setCur(e.target.value)}
                    placeholder={t('settings.currentPassword')}
                    aria-label={t('settings.currentPassword')}
                    autoComplete="current-password"
                  />
                  <Input
                    type="password"
                    value={pw}
                    onChange={(e) => setPw(e.target.value)}
                    placeholder={t('settings.newPassword')}
                    aria-label={t('reset.newPassword')}
                    autoComplete="new-password"
                  />
                  <Input
                    type="password"
                    value={pw2}
                    onChange={(e) => setPw2(e.target.value)}
                    placeholder={t('reset.confirmPassword')}
                    aria-label={t('reset.confirmPassword')}
                    autoComplete="new-password"
                  />
                </fieldset>
                {msg?.error && (
                  <p role="alert" className="mt-2 text-xs text-red-600">
                    {msg.text}
                  </p>
                )}
                <div className="mt-3 flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="quiet"
                    onClick={() => {
                      setOpen(false)
                      setMsg(null)
                      setCur('')
                      setPw('')
                      setPw2('')
                    }}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button size="sm" variant="primary" type="submit" busy={change.isPending} disabled={!cur || !pw}>
                    {t('reset.submit')}
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        <LinkedLogins />
      </Group>
    </>
  )
}

/** Slider + value + a small reset icon: the same shape for line width and zoom. */
function RangeControl({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
  disabled,
  resetLabel,
  onReset,
  canReset,
  valueAttr,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (v: number) => void
  disabled?: boolean
  resetLabel: string
  onReset: () => void
  canReset: boolean
  valueAttr: Record<string, string>
}) {
  return (
    <>
      <Slider
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={display}
        onChange={onChange}
        className="flex-1 sm:w-40 sm:flex-none"
      />
      <span className="w-14 text-right text-sm tabular-nums text-ink" {...valueAttr}>
        {display}
      </span>
      <button
        type="button"
        onClick={onReset}
        disabled={!canReset}
        aria-label={resetLabel}
        title={resetLabel}
        className={`${iconBtn} sm:order-first`}
      >
        <RestoreIcon size={14} />
      </button>
    </>
  )
}

const THEME_LABEL_KEY: Record<Theme, TKey> = { light: 'theme.light', dark: 'theme.dark', system: 'theme.system' }

function EditorSection() {
  const t = useT()
  const prefs = usePrefs()
  const full = prefs.lineWidth === LINE_WIDTH_FULL
  return (
    <Group title={t('settings.editor')} desc={t('settings.deviceOnlyAll')}>
      <Row id="lineWidth" title={t('settings.lineWidth')} help={t('settings.lineWidthDesc')} stack>
        <RangeControl
          label={t('settings.lineWidth')}
          value={full ? LINE_WIDTH_MAX : prefs.lineWidth}
          min={LINE_WIDTH_MIN}
          max={LINE_WIDTH_MAX}
          step={20}
          display={full ? t('settings.lineWidthFull') : `${prefs.lineWidth}px`}
          disabled={full}
          onChange={(v) => setPref('lineWidth', v)}
          resetLabel={t('settings.resetTo', { value: `${LINE_WIDTH_DEFAULT}px` })}
          onReset={() => setPref('lineWidth', LINE_WIDTH_DEFAULT)}
          canReset={prefs.lineWidth !== LINE_WIDTH_DEFAULT}
          valueAttr={{ 'data-line-width-value': '' }}
        />
      </Row>
      <Row id="lineWidthFull" title={t('settings.lineWidthFullRow')}>
        <Toggle
          label={t('settings.lineWidthFullRow')}
          checked={full}
          onChange={(v) => setPref('lineWidth', v ? LINE_WIDTH_FULL : LINE_WIDTH_DEFAULT)}
        />
      </Row>
      <Row id="spellcheck" title={t('settings.spellcheck')}>
        <Toggle label={t('settings.spellcheck')} checked={prefs.spellcheck} onChange={(v) => setPref('spellcheck', v)} />
      </Row>
      <Row id="wordCount" title={t('settings.wordCount')} help={t('settings.wordCountDesc')}>
        <Toggle label={t('settings.wordCount')} checked={prefs.wordCount} onChange={(v) => setPref('wordCount', v)} />
      </Row>
      <Row id="miniToc" title={t('settings.miniToc')} help={t('settings.miniTocDesc')}>
        <Toggle label={t('settings.miniToc')} checked={prefs.miniToc} onChange={(v) => setPref('miniToc', v)} />
      </Row>
    </Group>
  )
}

function FilesSection() {
  const t = useT()
  const prefs = usePrefs()
  return (
    <Group title={t('settings.filesLinks')} desc={t('settings.deviceOnlyAll')}>
      <Row id="launchPage" title={t('settings.launchPage')} help={t('settings.launchPageDesc')} stack>
        <Select<LaunchPage>
          label={t('settings.launchPage')}
          value={prefs.launchPage}
          onChange={(v) => setPref('launchPage', v)}
          options={[
            { value: 'last', label: t('settings.launchLast') },
            { value: 'home', label: t('settings.launchHome') },
          ]}
        />
      </Row>
      <Row
        id="newPageLocation"
        title={t('settings.newPageLocation')}
        help={t('settings.newPageLocationDesc', { key: shortcutLabel('app.newPage') ?? '' })}
       
        stack
      >
        <Select<NewPageLocation>
          label={t('settings.newPageLocation')}
          value={prefs.newPageLocation}
          onChange={(v) => setPref('newPageLocation', v)}
          options={[
            { value: 'root', label: t('settings.newPageRoot') },
            { value: 'child', label: t('settings.newPageChild') },
            { value: 'sibling', label: t('settings.newPageSibling') },
          ]}
        />
      </Row>
      <Row id="linkPreview" title={t('settings.linkPreview')} help={t('settings.linkPreviewDesc')}>
        <Toggle label={t('settings.linkPreview')} checked={prefs.linkPreview} onChange={(v) => setPref('linkPreview', v)} />
      </Row>
      <Row id="confirmDelete" title={t('settings.confirmDelete')} help={t('settings.confirmDeleteDesc')}>
        <Toggle
          label={t('settings.confirmDelete')}
          checked={prefs.confirmDelete}
          onChange={(v) => setPref('confirmDelete', v)}
        />
      </Row>
    </Group>
  )
}

function AppearanceSection() {
  const t = useT()
  const prefs = usePrefs()
  const { theme } = useTheme()
  return (
      <Group title={t('settings.appearance')}>
        <Row id="language" title={t('lang.label')} help={t('lang.description')} stack>
          <LanguageSelect />
        </Row>
        <Row id="theme" title={t('settings.theme')} help={t('settings.themeDesc')} deviceOnly stack>
          <Segmented<Theme>
            label={t('settings.theme')}
            value={theme}
            onChange={setTheme}
            options={(['light', 'dark', 'system'] as Theme[]).map((th) => ({ value: th, label: t(THEME_LABEL_KEY[th]) }))}
            className="max-sm:w-full max-sm:*:flex-1"
          />
        </Row>
        <Row id="zoom" title={t('settings.zoom')} help={t('settings.zoomDesc')} deviceOnly stack>
          <RangeControl
            label={t('settings.zoom')}
            value={prefs.zoom}
            min={ZOOM_MIN}
            max={ZOOM_MAX}
            step={5}
            display={`${prefs.zoom}%`}
            onChange={(v) => setPref('zoom', v)}
            resetLabel={t('settings.resetTo', { value: `${DEFAULT_PREFS.zoom}%` })}
            onReset={() => setPref('zoom', DEFAULT_PREFS.zoom)}
            canReset={prefs.zoom !== DEFAULT_PREFS.zoom}
            valueAttr={{ 'data-zoom-value': '' }}
          />
        </Row>
      </Group>
  )
}

function ConnectionsSection() {
  const t = useT()
  const mcpUrl = `${window.location.origin}/mcp`
  const [copied, setCopied] = useState(false)
  const copyMcp = async () => {
    try {
      await navigator.clipboard.writeText(mcpUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // No permission: the address is selectable text.
    }
  }
  return (
    <>
      <Group title={t('settings.aiApps')}>
        <Row id="mcp" title={t('settings.manageConnections')} desc={t('settings.aiAppsDesc')}>
          <Link to="/settings/connections" className={buttonClass('default', 'sm')}>
            {t('settings.manage')}
          </Link>
        </Row>
        <Row
          title={t('settings.mcpUrl')}
          desc={
            <code aria-label={t('settings.mcpUrl')} className="block select-all truncate font-mono text-xs">
              {mcpUrl}
            </code>
          }
        >
          <Button size="sm" onClick={() => void copyMcp()}>
            {copied ? t('common.copied') : t('common.copy')}
          </Button>
        </Row>
      </Group>
      <FeatureOn name="ical"><IcalSettings /></FeatureOn>
      <FeatureOn name="web-clipper"><WebClipperSettings /></FeatureOn>
    </>
  )
}

function ShortcutsSection() {
  const t = useT()
  return (
    <div>
      <ShortcutSettings />
      <p className="mt-4 px-4 text-xs leading-relaxed text-sub">
        {t('keys.desc')}{' '}
        {isMac
          ? t('settings.shortcutsMacHint', { key: formatKey('Mod-n', PLATFORM), alt: formatKey('Mod-Alt-n', PLATFORM) })
          : t('settings.shortcutsWinHint', { key: shortcutLabel('app.newPage') ?? '' })}
      </p>
    </div>
  )
}

function AboutSection() {
  const t = useT()
  const guide = `${REPO_URL}/blob/main/docs/${getLocale() === 'ko' ? 'GUIDE.ko.md' : 'GUIDE.md'}`
  const link = (href: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className={btn}>
      {t('common.open')}
      <ExternalLinkIcon size={12} />
    </a>
  )
  return (
    <Group title={t('settings.about')}>
      <div className="px-4 py-3">
        <VersionInfo />
      </div>
      <Row title={t('settings.guide')} help={t('settings.guideDesc')}>
        {link(guide)}
      </Row>
      <Row title={t('settings.github')} help={t('settings.githubDesc')}>
        {link(REPO_URL)}
      </Row>
      <LegalSettingsRows />
    </Group>
  )
}

/** What each section shows, and which group headings it leaves out (the section heading already says it). */
function SectionBody({ id, label }: { id: SettingsSectionId; label: string }) {
  switch (id) {
    case 'account':
      return (
        <SettingsFlat omitTitle={label}>
          <AccountGroup />
          <DeletedWorkspacesList />
          <Group>
            <DeleteAccount />
          </Group>
        </SettingsFlat>
      )
    case 'security':
      return (
        <SettingsFlat omitTitle>
          <TwoFactorSettings />
        </SettingsFlat>
      )
    case 'notifications':
      return (
        <SettingsFlat omitTitle={label}>
          <NotificationSettings />
          <FeatureOn name="web-push"><PushSettings /></FeatureOn>
        </SettingsFlat>
      )
    case 'editor':
      return (
        <SettingsFlat omitTitle>
          <EditorSection />
        </SettingsFlat>
      )
    case 'sidebar':
      return (
        <SettingsFlat omitTitle={label}>
          <SidebarSettings />
          <WorkspaceListSettings />
        </SettingsFlat>
      )
    case 'files':
      return (
        <SettingsFlat omitTitle>
          <FilesSection />
        </SettingsFlat>
      )
    case 'appearance':
      return (
        <SettingsFlat omitTitle>
          <AppearanceSection />
        </SettingsFlat>
      )
    case 'connections':
      return (
        <SettingsFlat omitTitle={label}>
          <ConnectionsSection />
        </SettingsFlat>
      )
    case 'shortcuts':
      return <ShortcutsSection />
    case 'offline':
      return (
        <SettingsFlat omitTitle>
          <OfflineSettings />
        </SettingsFlat>
      )
    case 'about':
      return (
        <SettingsFlat omitTitle>
          <AboutSection />
          <OnboardingSettings />
        </SettingsFlat>
      )
  }
}

export function Settings() {
  const t = useT()
  const { wsId } = useParams()
  const wide = useWide()
  const me = useMe().data
  const hash = decodeURIComponent(useLocation().hash.slice(1))
  // A wide screen always shows a section (the first one when the URL names none); a phone shows the list.
  const active: SettingsSectionId | null = isSectionId(hash) ? hash : wide ? 'account' : null

  return (
    <SettingsFrame
      title={t('common.settings')}
      label={t('settings.sections')}
      whose={{ icon: <WorkspaceAvatar name={me?.name ?? ''} size={40} />, name: me?.name ?? '', sub: me?.email }}
      groups={SETTINGS_GROUPS.map((g) => ({
        label: t(g),
        parts: SETTINGS_SECTIONS.filter((x) => x.group === g).map(({ id, label }) => ({ id, label: t(label), icon: SECTION_ICONS[id](16), rows: PERSONAL_ROWS[id].map((k) => t(k)) })),
      }))}
      active={active}
      to={(id) => ({ hash: id })}
      list={{ hash: '' }}
      home={wsId ? `/w/${wsId}` : '/'}
    >
      {active && <SectionBody id={active} label={t(SETTINGS_SECTIONS.find((x) => x.id === active)!.label)} />}
    </SettingsFrame>
  )
}
