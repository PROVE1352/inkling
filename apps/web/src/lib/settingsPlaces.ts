import type { WorkspaceCapabilities, WorkspaceDTO } from '@inkling/shared'
import type { TKey } from '../i18n'

// The parts of the two settings screens, in their order, and who sees which. The screens draw themselves from this
// list, and ⌘K and ⌘P find every part by its name (docs/adr/2692-*), so a search never names a part the screen would
// not show. The server enforces every rule by itself.

export const SETTINGS_SECTIONS = [
  { id: 'account', label: 'settings.account' },
  { id: 'security', label: 'settings.security' },
  { id: 'notifications', label: 'notifSettings.title' },
  { id: 'editor', label: 'settings.editor' },
  { id: 'sidebar', label: 'sidebarSettings.title' },
  { id: 'files', label: 'settings.filesLinks' },
  { id: 'appearance', label: 'settings.appearance' },
  { id: 'connections', label: 'settings.connections' },
  { id: 'shortcuts', label: 'settings.shortcuts' },
  { id: 'offline', label: 'settings.offline' },
  { id: 'about', label: 'settings.about' },
] as const satisfies readonly { id: string; label: TKey }[]
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id']

type Can = WorkspaceCapabilities
export const WORKSPACE_TABS = [
  { id: 'general', label: 'wsSettings.tabGeneral', show: () => true },
  { id: 'members', label: 'wsSettings.tabMembers', show: () => true },
  // Import and export: every member imports; who may export the whole workspace is a setting there.
  { id: 'files', label: 'wsSettings.tabFiles', show: () => true },
  { id: 'sharing', label: 'wsSettings.tabSharing', show: (c: Can) => c.manage, feature: 'public-links' },
  { id: 'agents', label: 'wsSettings.tabAgents', show: (c: Can) => c.manage },
  { id: 'audit', label: 'wsSettings.tabAudit', show: (c: Can) => c.manage },
  { id: 'review', label: 'wsSettings.tabReview', show: () => true },
  // Large pages (docs/adr/1103-*): owners and admins, like the audit log.
  { id: 'large', label: 'wsSettings.tabLargePages', show: (c: Can) => c.manage },
  { id: 'webhooks', label: 'wsSettings.tabWebhooks', show: (c: Can) => c.editSettings, feature: 'webhooks' },
  { id: 'slack', label: 'slack.tab', show: (c: Can) => c.editSettings, feature: 'slack' },
  { id: 'danger', label: 'wsSettings.tabDanger', show: () => true },
] as const satisfies readonly { id: string; label: TKey; show: (c: Can) => boolean; feature?: string }[]
export type WorkspaceTabId = (typeof WORKSPACE_TABS)[number]['id']

/** Older servers without WorkspaceDTO.can: derive the owner-only behaviour they had. */
export function capsOf(ws: Pick<WorkspaceDTO, 'role' | 'can'>): WorkspaceCapabilities {
  if (ws.can) return ws.can
  const owner = ws.role === 'owner'
  return { manage: owner, editSettings: owner, addMembers: true, inviteLink: owner, export: true, publish: owner }
}

/** The tabs this person sees; `off` = what the server turned off (DISABLED_FEATURES, docs/adr/2507-*). A guest has no such screen. */
export function visibleWorkspaceTabs(
  ws: Pick<WorkspaceDTO, 'role' | 'can'>,
  off: ReadonlySet<string>,
): { id: WorkspaceTabId; label: TKey }[] {
  if (ws.role === 'guest') return []
  const can = capsOf(ws)
  return WORKSPACE_TABS.filter((x) => x.show(can) && !('feature' in x && off.has(x.feature)))
}

/**
 * The screen has few tabs; what is opened now and then shares one (docs/adr/2692-*). The address keeps naming the part
 * (?tab=audit), so links from before, notifications and webhooks open the same thing as ever.
 */
const TAB_GROUPS: { id: string; label: TKey; parts: WorkspaceTabId[] }[] = [
  { id: 'general', label: 'wsSettings.tabGeneral', parts: ['general', 'danger'] },
  { id: 'manage', label: 'wsSettings.tabManage', parts: ['audit', 'review', 'large'] },
  { id: 'connect', label: 'wsSettings.tabConnect', parts: ['webhooks', 'slack'] },
]
export type WorkspaceTabGroup = { id: string; label: TKey; parts: { id: WorkspaceTabId; label: TKey }[] }

/** The visible parts, grouped, a group where its first part stands. One part alone goes by its own name. */
export function groupWorkspaceTabs(visible: { id: WorkspaceTabId; label: TKey }[]): WorkspaceTabGroup[] {
  const out: WorkspaceTabGroup[] = []
  for (const part of visible) {
    const def = TAB_GROUPS.find((g) => g.parts.includes(part.id))
    const at = def && out.find((g) => g.id === def.id)
    if (at) at.parts.push(part)
    else out.push({ id: def?.id ?? part.id, label: part.label, parts: [part] })
  }
  return out.map((g) => (g.parts.length > 1 ? { ...g, label: TAB_GROUPS.find((d) => d.id === g.id)!.label } : g))
}

export type SettingsPlace = { id: string; group: TKey; label: TKey; to: string }

/** Every part of both screens this person can open, with its address. */
export function settingsPlaces(ws: Pick<WorkspaceDTO, 'id' | 'role' | 'can'>, off: ReadonlySet<string>): SettingsPlace[] {
  return [
    ...visibleWorkspaceTabs(ws, off).map((x) => ({
      id: `ws-settings-${x.id}`,
      group: 'wsSettings.menu' as const,
      label: x.label,
      to: `/w/${ws.id}/workspace-settings?tab=${x.id}`,
    })),
    ...SETTINGS_SECTIONS.map((x) => ({ id: `settings-${x.id}`, group: 'common.settings' as const, label: x.label, to: `/w/${ws.id}/settings#${x.id}` })),
  ]
}
