// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The shared parts (docs/UI.md): names for screen readers, one tab stop, and screens that use them do not draw their own.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { Button, IconButton } from './Button'
import { Choice, DateInput, Field, Input, Segmented } from './Field'
import { Group, ListRow } from './Group'
import { Notice } from './Notice'
import { Switch } from './Switch'

const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el))
const noop = () => {}

describe('components/ui', () => {
  it('a field: the label names the control and the error is read with it', () => {
    const out = html(h(Field, { label: 'Name', error: 'Too short' }, h(Input, { value: '', onChange: noop })))
    const id = /<label for="([^"]+)"/.exec(out)[1]
    assert.ok(out.includes(`<input id="${id}"`) || new RegExp(`<input[^>]* id="${id}"`).test(out))
    assert.ok(out.includes(`aria-describedby="${id}-note"`))
    assert.match(out, /role="alert"/)
  })
  it('the date button keeps the native input, with its name and its words', () => {
    const out = html(h(DateInput, { value: '2026-09-30', onChange: noop, label: 'Due date', display: 'Today' }))
    assert.match(out, /type="date"[^>]*aria-label="Due date"/)
    assert.match(out, />Today</)
  })
  it('segments: one tab stop, on the chosen one', () => {
    const out = html(h(Segmented, { label: 'Who', value: 'b', onChange: noop, options: ['a', 'b', 'c'].map((v) => ({ value: v, label: v })) }))
    assert.equal(out.match(/tabindex="0"/g).length, 1)
    assert.match(out, /aria-checked="true" tabindex="0">b/)
  })
  it('a busy button cannot be pressed; an icon button and a switch have names', () => {
    assert.match(html(h(Button, { busy: true }, 'Save')), /disabled=""/)
    assert.match(html(h(IconButton, { label: 'Close' }, 'x')), /aria-label="Close"/)
    assert.match(html(h(Switch, { label: 'On', checked: true, onChange: noop })), /role="switch" aria-checked="true" aria-label="On"/)
  })
  it('a group is named by its heading; a row with an address is a link', () => {
    const out = html(h(Group, { title: 'Recent', count: 2 }, h(ListRow, { title: 'Notes', to: '/w/1', current: true })))
    const id = /aria-labelledby="([^"]+)"/.exec(out)[1]
    assert.ok(out.includes(`<h2 id="${id}"`))
    assert.match(out, /<a class="nd-row [^>]*aria-current="true"[^>]*href="\/w\/1"/)
  })
  it('a failure is announced at once, other news politely', () => {
    assert.match(html(h(Notice, { tone: 'danger' }, 'x')), /role="alert"/)
    assert.match(html(h(Notice, {}, 'x')), /role="status"/)
    assert.match(html(h(Choice, { name: 'n', checked: true, onChange: noop, title: 't' })), /type="radio"/)
  })
  it('converted screens draw no buttons, inputs or boxes of their own', () => {
    const converted = [
      'pages/DueView.tsx',
      'pages/ActivityView.tsx',
      'pages/WorkspaceHome.tsx',
      'pages/Settings.tsx',
      'pages/Connections.tsx',
      'pages/OAuthAuthorize.tsx',
      'components/HomeLists.tsx',
      'components/HomeWeek.tsx',
      'components/RightPanel.tsx',
      'components/PageReview.tsx',
      'components/PageChanges.tsx',
      'components/comments/CommentsPanel.tsx',
      'components/comments/CommentComposer.tsx',
      'components/ShareModal.tsx',
      'components/SharePeople.tsx',
      'components/ShareLinkOptions.tsx',
      'components/ShareChartsOption.tsx',
      'components/AiAccessModal.tsx',
      'components/PageLockModal.tsx',
      'components/MoveModal.tsx',
      'components/HistoryModal.tsx',
      'components/TrashModal.tsx',
      'components/TemplateGalleryModal.tsx',
      'components/SaveAsTemplateModal.tsx',
      'components/ShortcutsModal.tsx',
      'components/PageVerify.tsx',
      'components/PageFollow.tsx',
      'components/SplitPageModal.tsx',
      'components/quickNote/QuickNote.tsx',
      'components/quickNote/AddToPageModal.tsx',
      'lib/offline/RecoveryDialog.tsx',
      'pages/Clip.tsx',
      'components/NotionPublishModal.tsx',
      'components/SuggestionsPanel.tsx',
      'components/AgentView.tsx',
      'components/Toast.tsx',
      'components/McpSetup.tsx',
      'pages/LaterView.tsx',
      'pages/ThreadsView.tsx',
      'pages/SharedView.tsx',
      'pages/TagsView.tsx',
      'pages/GlobalCalendar.tsx',
      'pages/GraphView.tsx',
      'components/Sidebar.tsx',
      'components/PageTree.tsx',
      'components/PageTreeItem.tsx',
      'components/TreeDivider.tsx',
      'components/AccountMenu.tsx',
      'components/NotificationBell.tsx',
      'components/SearchModal.tsx',
      'components/CommandPalette.tsx',
      'components/SearchWindow.tsx',
      'components/LaterPanel.tsx',
      'components/FolderView.tsx',
      'components/DayPopover.tsx',
      'components/graph/GraphControls.tsx',
      'pages/Admin.tsx',
      'pages/ConnectAi.tsx',
      'pages/JoinWorkspace.tsx',
      'pages/Login.tsx',
      'pages/Onboarding.tsx',
      'pages/PageInvite.tsx',
      'pages/Register.tsx',
      'pages/ResetPassword.tsx',
      'pages/SlackLink.tsx',
      'pages/VerifyEmail.tsx',
      'pages/WorkspaceSettings.tsx',
      'components/AdminUserTokens.tsx',
      'components/AgentRulesEditor.tsx',
      'components/EmailVerifyBanner.tsx',
      'components/GuestsPanel.tsx',
      'components/LargePagesPanel.tsx',
      'components/MembersPanel.tsx',
      'components/NotificationSettings.tsx',
      'components/PageSectionPicker.tsx',
      'components/PushSettings.tsx',
      'components/SettingsFrame.tsx',
      'components/ShortcutSettings.tsx',
      'components/SidebarSettings.tsx',
      'components/SlackPanel.tsx',
      'components/TwoFactorRequired.tsx',
      'components/TwoFactorSettings.tsx',
      'components/WebhooksPanel.tsx',
      'components/WorkspaceAgents.tsx',
      'components/WorkspaceDanger.tsx',
      'components/WorkspaceFiles.tsx',
      'components/WorkspaceOrganizer.tsx',
      'components/account/AdminExpiry.tsx',
      'components/account/DeleteAccount.tsx',
      'components/account/LeaveAlone.tsx',
      'components/admin/AdminBans.tsx',
      'components/admin/AdminKeys.tsx',
      'components/admin/AdminRequests.tsx',
      'components/admin/AdminUsers.tsx',
      'components/admin/adminParts.tsx',
      'components/auth/AuthScreen.tsx',
      'components/legal/ConsentItems.tsx',
      'components/legal/ConsentScreen.tsx',
      'components/legal/LegalDocPage.tsx',
      'components/quota/WorkspaceUsage.tsx',
      'backup/AdminBackups.tsx',
      'lib/offline/OfflineSettings.tsx',
      'onboarding/Checklist.tsx',
      'onboarding/OnboardingSettings.tsx',
      'plugins/AdminPlugins.tsx',
      'status/AdminStatusCards.tsx',
      ...['AutomationEditor', 'AutomationsModal', 'CalendarView', 'EmptyDatabase', 'FieldsModal', 'FormView', 'GalleryView', 'ImportModal', 'ListView', 'PropertiesMenu', 'RowTemplateMenus', 'SheetSyncModal', 'TimelineView', 'ViewSettings', 'ViewTabs'].map((n) => `components/collection/${n}.tsx`),
      'components/charts/ChartSettings.tsx',
    ]
    for (const f of converted) {
      const text = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
      assert.doesNotMatch(text, /border border-line/, f)
      assert.doesNotMatch(text, /className="[^"]*\bbg-accent\b[^"]*\bpx-[2-9]/, f)
    }
  })
})
