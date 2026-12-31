import type { WorkspaceCapabilities, WorkspaceDTO } from '@inkling/shared'
import type { TKey } from '../i18n'

// The parts of the two settings screens, in their order, and who sees which. The screens draw themselves from this
// list, and ⌘K and ⌘P find every part by its name (docs/adr/2692-*), so a search never names a part the screen would
// not show. The server enforces every rule by itself.

export const SETTINGS_SECTIONS = [
  { id: 'account', label: 'settings.account', group: 'settings.groupAccount' },
  { id: 'security', label: 'settings.security', group: 'settings.groupAccount' },
  { id: 'connections', label: 'settings.connections', group: 'settings.groupAccount' },
  { id: 'appearance', label: 'settings.appearance', group: 'settings.groupApp' },
  { id: 'editor', label: 'settings.editor', group: 'settings.groupApp' },
  { id: 'sidebar', label: 'sidebarSettings.title', group: 'settings.groupApp' },
  { id: 'notifications', label: 'notifSettings.title', group: 'settings.groupApp' },
  { id: 'shortcuts', label: 'settings.shortcuts', group: 'settings.groupApp' },
  { id: 'files', label: 'settings.filesLinks', group: 'settings.groupDevice' },
  { id: 'offline', label: 'settings.offline', group: 'settings.groupDevice' },
  { id: 'about', label: 'settings.about', group: 'settings.groupDevice' },
] as const satisfies readonly { id: string; label: TKey; group: TKey }[]
export const SETTINGS_GROUPS = ['settings.groupAccount', 'settings.groupApp', 'settings.groupDevice'] as const satisfies readonly TKey[]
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
 * The list at the left of the screen (docs/adr/2945-*): first what people come for, then what an owner looks at now and
 * then, then other services. "Danger" is the end of the general part, not an item of its own. The address names the
 * part (?tab=audit) as it always did.
 */
const PART_GROUPS: { id: string; label?: TKey; parts: WorkspaceTabId[] }[] = [
  { id: 'main', parts: ['general', 'members', 'agents', 'sharing', 'files'] },
  { id: 'manage', label: 'wsSettings.tabManage', parts: ['audit', 'review', 'large'] },
  { id: 'connect', label: 'wsSettings.tabConnect', parts: ['webhooks', 'slack'] },
]
export type WorkspacePartGroup = { id: string; label?: TKey; parts: { id: WorkspaceTabId; label: TKey }[] }

/** The visible parts in the groups of the list. A group with one part gives it to the first group: no name over one row. */
export function groupWorkspaceParts(visible: { id: WorkspaceTabId; label: TKey }[]): WorkspacePartGroup[] {
  const out: WorkspacePartGroup[] = []
  for (const g of PART_GROUPS) {
    const parts = g.parts.flatMap((id) => visible.find((v) => v.id === id) ?? [])
    if (parts.length > 1 || !out[0]) out.push({ ...g, parts })
    else out[0].parts.push(...parts)
  }
  return out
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
