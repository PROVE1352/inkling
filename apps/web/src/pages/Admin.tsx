import type { ReactNode } from 'react'
import { Navigate, useLocation, useParams } from 'react-router'
import { useMe, useResetRequests } from '../api'
import { AdminBackupsSection } from '../backup/AdminBackups'
import { AdminBans } from '../components/admin/AdminBans'
import { AdminKeys } from '../components/admin/AdminKeys'
import { AdminRequests } from '../components/admin/AdminRequests'
import { AdminUsers } from '../components/admin/AdminUsers'
import type { SettingSection } from '@inkling/shared'
import { SETTING_SECTIONS } from '@inkling/shared'
import { SettingChanges } from '../components/admin/settings/Changes'
import { FileSettings, SettingsPart, useLatest } from '../components/admin/settings/sections'
import { useDrafts, useServerSettings } from '../components/admin/settings/store'
import { featureLabel, settingLabel } from '../components/admin/settings/words'
import { CheckSquareIcon, ClockIcon, DatabaseIcon, FileTextIcon, GaugeIcon, HistoryIcon, KeyIcon, LockIcon, LogInIcon, MailIcon, MonitorIcon, PlugIcon, RefreshIcon, SettingsIcon, UserIcon, UsersIcon } from '../components/Icons'
import { useFeatureOff } from '../components/quota/features'
import { SettingsFrame, type SettingsPartGroup } from '../components/SettingsFrame'
import { useWide } from '../lib/settingsWindow'
import { useT, type TKey } from '../i18n'
import { AdminPluginsSection } from '../plugins/AdminPlugins'
import { usePluginsEnabled } from '../plugins/api'
import { AdminStatusCards, AdminUrgent } from '../status/AdminStatusCards'
import { useAdminStatus } from '../status/api'
import { isUrgent } from '../status/seen'

const isSection = (id: string | null): id is SettingSection => SETTING_SECTIONS.some((s) => s === id)

const Count = ({ n }: { n: number }) => <span className="rounded-full bg-red-600 px-1.5 py-0.5 font-medium leading-none text-white">{n}</span>

// The admin screen: the same list and sections as the settings (docs/adr/2945-*). `#backups` in the address opens one.
export function Admin() {
  const t = useT()
  const { wsId } = useParams()
  const hash = decodeURIComponent(useLocation().hash.slice(1))
  const wide = useWide()
  const me = useMe()
  const isAdmin = me.data?.isAdmin ?? false
  // password reset turned off by the server (DISABLED_FEATURES, docs/adr/2507-*)
  const resetOff = useFeatureOff('password-reset')
  const waiting = (useResetRequests(isAdmin && !resetOff).data ?? []).filter((r) => r.status === 'pending').length
  const plugins = usePluginsEnabled()
  const settings = useServerSettings(isAdmin).data
  const drafts = useDrafts()
  const urgent = (useAdminStatus(isAdmin).data?.issues ?? []).filter(isUrgent).length
  const latest = useLatest(isAdmin && settings?.settings.find((s) => s.name === 'UPDATE_CHECK')?.value === 'github').data

  // Signed in but not an admin: send back to the workspace.
  if (me.isLoading) return null
  const home = wsId ? `/w/${wsId}` : '/'
  if (!isAdmin) return <Navigate to={home} replace />

  // a part of the server settings: how many of its values wait to be saved, and its rows for the search
  const part = (id: SettingSection, icon: ReactNode, news?: ReactNode) => {
    const of = settings?.settings.filter((s) => s.section === id) ?? []
    const waiting = of.filter((s) => drafts[s.name]).length
    return {
      id,
      label: t(`serverSettings.section.${id}` as TKey),
      icon,
      rows: [...of.map((s) => settingLabel(s.name)), ...(id === 'features' ? (of.find((s) => s.kind === 'features')?.options ?? []).map(featureLabel) : [])],
      end: waiting > 0 ? <span title={t('serverSettings.unsaved', { count: waiting })}>{waiting}</span> : news,
    }
  }
  const groups: SettingsPartGroup[] = [
    {
      parts: [
        { id: 'status', label: t('adminStatus.title'), icon: <MonitorIcon size={16} />, end: urgent > 0 ? <Count n={urgent} /> : undefined },
        part('update', <RefreshIcon size={16} />, latest?.updateAvailable ? latest.latest?.version : undefined),
        { id: 'backups', label: t('backup.title'), icon: <DatabaseIcon size={16} /> },
        { id: 'changes', label: t('serverSettings.changes'), icon: <HistoryIcon size={16} /> },
        ...(plugins ? [{ id: 'plugins', label: t('plugins.adminTitle'), icon: <PlugIcon size={16} /> }] : []),
      ],
    },
    {
      label: t('serverSettings.title'),
      parts: [
        part('general', <SettingsIcon size={16} />),
        part('signup', <UserIcon size={16} />),
        part('login', <LogInIcon size={16} />),
        part('mail', <MailIcon size={16} />),
        part('limits', <GaugeIcon size={16} />),
        part('features', <CheckSquareIcon size={16} />),
        part('links', <PlugIcon size={16} />),
        { id: 'files', label: t('serverSettings.fileTitle'), icon: <FileTextIcon size={16} />, rows: settings?.file.map((f) => settingLabel(f.name)) },
      ],
    },
    {
      label: t('admin.groupPeople'),
      parts: [
        { id: 'users', label: t('admin.users'), icon: <UsersIcon size={16} /> },
        { id: 'keys', label: t('admin.keysTitle'), icon: <KeyIcon size={16} /> },
        ...(resetOff
          ? []
          : [
              {
                id: 'requests',
                label: t('admin.resetRequests'),
                icon: <ClockIcon size={16} />,
                end: waiting > 0 ? <Count n={waiting} /> : undefined,
              },
            ]),
        { id: 'bans', label: t('admin.bannedIps'), icon: <LockIcon size={16} /> },
      ],
    },
  ]
  const known = groups.some((g) => g.parts.some((p) => p.id === hash))
  const active = known ? hash : wide ? 'status' : null

  return (
    <SettingsFrame
      title={t('admin.title')}
      whose={{ icon: <span className="grid size-10 place-items-center rounded-lg bg-hover text-sub"><MonitorIcon size={20} /></span>, name: t('admin.title'), sub: window.location.host }}
      label={t('settings.sections')}
      groups={groups}
      active={active}
      to={(id) => ({ hash: id })}
      list={{ hash: '' }}
      home={home}
      above={<AdminUrgent />}
    >
      {active === 'status' && <AdminStatusCards />}
      {active === 'backups' && <AdminBackupsSection />}
      {active === 'changes' && <SettingChanges />}
      {isSection(active) && <SettingsPart key={active} id={active} />}
      {active === 'files' && <FileSettings />}
      {active === 'plugins' && <AdminPluginsSection />}
      {active === 'users' && <AdminUsers />}
      {active === 'keys' && <AdminKeys />}
      {active === 'requests' && <AdminRequests />}
      {active === 'bans' && <AdminBans />}
    </SettingsFrame>
  )
}
