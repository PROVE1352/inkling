import type { TKey } from '../i18n'
import type { SettingsSectionId, WorkspaceTabId } from './settingsPlaces'

// What the search of the settings finds inside a part, by the names that stand there (docs/adr/2947-*). A part the
// person does not have is not in the list of the frame, so its rows are not found either.
// settingsIndex.test.ts holds this against the rows of the components.

type Rows = readonly TKey[]

export const PERSONAL_ROWS: Record<SettingsSectionId, Rows> = {
  account: ['status.title', 'settings.passwordRow', 'settings.logins', 'accountLifecycle.deleteTitle'],
  security: ['twofa.title'],
  connections: ['settings.manageConnections', 'settings.mcpUrl', 'ical.title', 'clipSettings.title', 'clipSettings.bookmarklet', 'clipSettings.share', 'clipSettings.defaultLocation'],
  appearance: ['lang.label', 'settings.theme', 'settings.zoom'],
  editor: ['settings.lineWidth', 'settings.lineWidthFullRow', 'settings.spellcheck', 'settings.wordCount', 'settings.miniToc'],
  sidebar: ['sidebarSettings.title', 'wsGroups.title'],
  notifications: [
    'notifSettings.emailInstant', 'notifSettings.emailDigest', 'notifSettings.threadAutoFollow', 'notifSettings.threadReplies', 'notifSettings.agentHandoffCopy',
    'notifSettings.subscriptions', 'push.title', 'push.thisDevice', 'push.enabled', 'push.kinds', 'push.hideContent', 'push.devices',
  ],
  shortcuts: [],
  files: ['settings.launchPage', 'settings.newPageLocation', 'settings.linkPreview', 'settings.confirmDelete'],
  offline: ['offline.settingTitle', 'offline.recoveryTitle'],
  about: ['settings.guide', 'settings.github', 'getStarted.settings.intro', 'getStarted.settings.checklist'],
}

export const WORKSPACE_ROWS: Record<WorkspaceTabId, Rows> = {
  general: [
    'wsSettings.groupWorkspace', 'wsSettings.inviteLink', 'wsSettings.memberAdd', 'wsSettings.guestPolicy', 'wsTwoFactor.title', 'wsTwoFactor.grace', 'wsSettings.trashRetention',
    'wsSettings.reviewInterval', 'wsSettings.auditRetention', 'sidebarOrder.sharedTitle', 'sidebarOrder.privateTitle', 'limits.usageTitle', 'wsDanger.leave',
    'wsSettings.transferTitle', 'wsSettings.deleteTitle',
  ],
  members: ['guests.title'],
  agents: ['agents.connections', 'agents.blocks', 'agentPolicy.group', 'agentInk.title', 'agentTaint.title', 'agentUploads.title', 'agentDefault.title'],
  sharing: ['wsSettings.publicOff', 'wsSettings.shareDefaultExpiry', 'wsSettings.sharePasswordRequired'],
  files: ['wsSettings.importFiles', 'wsSettings.importFolder', 'wsSettings.importNotion', 'wsSettings.exportNow', 'wsSettings.exportPolicy'],
  audit: [],
  review: [],
  large: [],
  webhooks: [],
  slack: ['slack.manifest', 'slack.botToken', 'slack.signingSecret', 'slack.channelId', 'slack.enabled', 'slack.eventsTitle', 'slack.linksTitle'],
  danger: [],
}

export type Found = { part: string; label: string; row?: string }

const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/\s+/g, '')

/** Parts by their name first, then the rows; every word typed has to be in the name of the row or of its part. */
export function findSettings(parts: { id: string; label: string; rows?: string[] }[], query: string): Found[] {
  const words = query.split(/\s+/).map(norm).filter(Boolean)
  if (!words.length) return []
  const has = (text: string) => words.every((w) => norm(text).includes(w))
  return [
    ...parts.filter((p) => has(p.label)).map((p) => ({ part: p.id, label: p.label })),
    ...parts.flatMap((p) =>
      (p.rows ?? []).filter((r) => r !== p.label && words.some((w) => norm(r).includes(w)) && has(`${r} ${p.label}`)).map((r) => ({ part: p.id, label: r, row: r })),
    ),
  ]
}
