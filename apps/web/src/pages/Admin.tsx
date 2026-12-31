import { Navigate, useLocation, useParams } from 'react-router'
import { useMe, useResetRequests } from '../api'
import { AdminBackupsSection } from '../backup/AdminBackups'
import { AdminBans } from '../components/admin/AdminBans'
import { AdminKeys } from '../components/admin/AdminKeys'
import { AdminRequests } from '../components/admin/AdminRequests'
import { AdminUsers } from '../components/admin/AdminUsers'
import { ClockIcon, DatabaseIcon, KeyIcon, LockIcon, MonitorIcon, PlugIcon, UsersIcon } from '../components/Icons'
import { useFeatureOff } from '../components/quota/features'
import { SettingsFrame, type SettingsPartGroup } from '../components/SettingsFrame'
import { useWide } from '../lib/settingsWindow'
import { useT } from '../i18n'
import { AdminPluginsSection } from '../plugins/AdminPlugins'
import { usePluginsEnabled } from '../plugins/api'
import { AdminStatusCards, AdminUrgent } from '../status/AdminStatusCards'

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

  // Signed in but not an admin: send back to the workspace.
  if (me.isLoading) return null
  const home = wsId ? `/w/${wsId}` : '/'
  if (!isAdmin) return <Navigate to={home} replace />

  const groups: SettingsPartGroup[] = [
    {
      parts: [
        { id: 'status', label: t('adminStatus.title'), icon: <MonitorIcon size={16} /> },
        { id: 'backups', label: t('backup.title'), icon: <DatabaseIcon size={16} /> },
        ...(plugins ? [{ id: 'plugins', label: t('plugins.adminTitle'), icon: <PlugIcon size={16} /> }] : []),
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
                end: waiting > 0 ? <span className="rounded-full bg-red-600 px-1.5 py-0.5 font-medium leading-none text-white">{waiting}</span> : undefined,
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
      {active === 'plugins' && <AdminPluginsSection />}
      {active === 'users' && <AdminUsers />}
      {active === 'keys' && <AdminKeys />}
      {active === 'requests' && <AdminRequests />}
      {active === 'bans' && <AdminBans />}
    </SettingsFrame>
  )
}
