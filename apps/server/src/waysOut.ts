/**
 * Every way in which the server tells somebody of pages (docs/adr/3017-*). Tests only. `pageLimitWays.db.test.ts` compares these
 * lists with the source: a route, tool, socket message, mail, event or CLI address that is not in one of them fails it, and
 * what is in a list is tried on pages the asker may not see.
 *
 * Reading routes are in no list: every GET route there is gets asked (sweepKit.ts `reads`, with its few exceptions in NOT_READ).
 */
import type { World } from './sweepKit'

type Json = Record<string, unknown>

/** What the address of a route or the body names, on a hidden page `x`: the page itself or something that hangs on it. */
export type Named = 'page' | 'database' | 'thread' | 'suggestion' | 'view' | 'rowTemplate' | 'later' | 'seq' | 'file' | 'snapshot'

/** The things that hang on a hidden page, by the key of `World.hang`. */
export const HANGS: Record<Exclude<Named, 'page' | 'database'>, string> = {
  thread: 'pay.thread', suggestion: 'pay.suggestion', view: 'view', rowTemplate: 'rowTemplate', later: 'later', seq: 'seq', file: 'pay.file', snapshot: 'snapshot',
}

/** Asked twice, about something hidden and about something that never was: the answers have to be the same. */
export const PROBED: { route: string; names: Named; body?: (w: World, x: string) => Json }[] = [
  ...[
    'DELETE /pages/:id', 'DELETE /pages/:id/access/:userId', 'DELETE /pages/:id/agent-instructions', 'POST /pages/:id/bookmark', 'DELETE /pages/:id/claims', 'DELETE /pages/:id/collection/sheet-sync',
    'POST /pages/:id/collection/sheet-sync/run', 'POST /pages/:id/duplicate', 'POST /pages/:id/expand-canvas', 'DELETE /pages/:id/invites/:inviteId', 'POST /pages/:id/notifications/read', 'DELETE /pages/:id/purge',
    'POST /pages/:id/restore', 'DELETE /pages/:id/share', 'POST /pages/:id/share', 'POST /pages/:id/snapshots', 'POST /pages/:id/snapshots/:sid/restore', 'DELETE /pages/:id/sync', 'DELETE /pages/:id/verification', 'POST /pages/:id/view',
    'POST /pages/:id/unlinked/:source/link', 'POST /pages/:id/review', 'POST /pages/:id/rotation/target', 'PUT /pages/:id/run-seen',
  ].map((route) => ({ route, names: 'page' as const, body: () => ({}) })),
  { route: 'PATCH /pages/:id', names: 'page', body: () => ({ title: 'x' }) },
  { route: 'PUT /pages/:id/access', names: 'page', body: (w) => ({ userId: w.people.other.id, level: 'view' }) },
  { route: 'PUT /pages/:id/agent-instructions', names: 'page', body: () => ({ mode: 'always' }) },
  { route: 'PUT /pages/:id/agent-rules', names: 'page', body: () => ({ rules: {} }) },
  { route: 'PUT /pages/:id/ai-access', names: 'page', body: () => ({ level: 'none' }) },
  { route: 'POST /pages/:id/button-webhook', names: 'page', body: (w) => ({ blockId: 'b', webhookId: w.hang.webhook }) },
  { route: 'PUT /pages/:id/child-sort', names: 'page', body: () => ({ childSort: 'title' }) },
  { route: 'POST /pages/:id/claims', names: 'page', body: (w) => ({ section: `${w.word.plan}-plan` }) },
  { route: 'POST /pages/:id/comments', names: 'page', body: () => ({ blockId: 'b', body: 'x' }) },
  { route: 'POST /pages/:id/comments', names: 'page', body: (w) => ({ blockId: 'b', body: 'x', threadId: w.hang['pay.thread'], choice: 0 }) },
  { route: 'POST /pages/:id/content', names: 'page', body: () => ({ markdown: 'x', mode: 'append' }) },
  { route: 'PUT /pages/:id/divider', names: 'page', body: () => ({ on: true }) },
  { route: 'PUT /pages/:id/ink', names: 'page', body: () => ({ strokes: [] }) },
  { route: 'PUT /pages/:id/limit', names: 'page', body: () => ({ roleIds: null }) },
  { route: 'POST /pages/:id/limit/preview', names: 'page', body: () => ({ roleIds: null }) },
  { route: 'PUT /pages/:id/living', names: 'page', body: () => ({ living: true }) },
  { route: 'PUT /pages/:id/lock', names: 'page', body: () => ({ locked: true }) },
  { route: 'PUT /pages/:id/owner', names: 'page', body: () => ({ ownerId: null }) },
  { route: 'PUT /pages/:id/pin', names: 'page', body: () => ({ pinned: true }) },
  { route: 'PATCH /pages/:id/props', names: 'page', body: () => ({ props: {} }) },
  { route: 'POST /pages/:id/publish/notion', names: 'page', body: () => ({ parentUrl: 'https://www.notion.so/x-0123456789abcdef0123456789abcdef', dryRun: true }) },
  // with the mark of a preview that is not this one: answered with a new preview
  { route: 'POST /pages/:id/revert', names: 'page', body: () => ({ via: 'Setup', expect: '0'.repeat(32) }) },
  { route: 'POST /pages/:id/row-history/undo', names: 'page', body: () => ({ call: 'last' }) },
  { route: 'POST /pages/:id/row-history/undo', names: 'page', body: (w) => ({ call: w.hang.call }) },
  { route: 'PUT /pages/:id/rotation', names: 'page', body: () => ({ mode: 'off' }) },
  { route: 'POST /pages/:id/section', names: 'page', body: () => ({ ref: 'x', markdown: 'x', mode: 'append' }) },
  { route: 'POST /pages/:id/sections', names: 'page', body: () => ({ edits: [{ ref: 'x', markdown: 'x', mode: 'append' }] }) },
  { route: 'PATCH /pages/:id/share', names: 'page', body: () => ({ expiresAt: null }) },
  { route: 'POST /pages/:id/split', names: 'page', body: () => ({ level: 2 }) },
  { route: 'PUT /pages/:id/subscription', names: 'page', body: () => ({ level: 'all' }) },
  { route: 'PUT /pages/:id/sync/md', names: 'page', body: () => ({ markdown: 'x', expectedRevision: 'x' }) },
  { route: 'PATCH /pages/:id/tasks/:blockId', names: 'page', body: () => ({ checked: true }) },
  { route: 'POST /pages/:id/threads/read', names: 'page', body: (w) => ({ threads: [{ threadId: w.ws, lastCommentId: w.ws }] }) },
  { route: 'POST /pages/:id/verification', names: 'page', body: () => ({ expiresInDays: 30 }) },
  { route: 'PUT /pages/:id/votes/:fieldId', names: 'page', body: () => ({ voted: true, anonymous: false }) },
  { route: 'PUT /pages/:id/collection/fields', names: 'database', body: () => ({ fields: [] }) },
  { route: 'POST /pages/:id/collection/fields/check', names: 'database', body: () => ({ fields: [{ id: 'x', type: 'text' }] }) },
  { route: 'POST /pages/:id/collection/row-templates', names: 'database', body: () => ({ name: 'x' }) },
  { route: 'POST /pages/:id/collection/rows', names: 'database', body: () => ({ title: 'x' }) },
  { route: 'POST /pages/:id/collection/rows/batch', names: 'database', body: () => ({ rows: [{ title: 'x' }] }) },
  { route: 'PATCH /pages/:id/collection/rows/batch', names: 'database', body: (w) => ({ rows: [{ id: w.ws, props: {} }] }) },
  { route: 'POST /pages/:id/collection/rows/many', names: 'database', body: () => ({ rows: [{ title: 'x' }] }) },
  { route: 'PUT /pages/:id/collection/sheet-sync', names: 'database', body: () => ({ url: 'https://docs.google.com/spreadsheets/d/x/edit', keyColumn: 'A' }) },
  { route: 'POST /pages/:id/collection/views', names: 'database', body: () => ({ name: 'x', type: 'table' }) },
  { route: 'POST /collections/:id/automations', names: 'database', body: () => ({ name: 'x', trigger: { type: 'rowAdded' }, actions: [{ type: 'notify', creator: true }] }) },
  { route: 'PATCH /collections/:id/automations/:ruleId', names: 'database', body: () => ({ enabled: false }) },
  { route: 'DELETE /collections/:id/automations/:ruleId', names: 'database' },
  { route: 'PATCH /collection-views/:id', names: 'view', body: () => ({ name: 'x' }) },
  { route: 'DELETE /collection-views/:id', names: 'view' },
  { route: 'POST /collection-views/:id/form-link', names: 'view', body: () => ({}) },
  { route: 'DELETE /collection-views/:id/form-link', names: 'view' },
  { route: 'PATCH /collection-row-templates/:id', names: 'rowTemplate', body: () => ({ name: 'x' }) },
  { route: 'DELETE /collection-row-templates/:id', names: 'rowTemplate' },
  { route: 'PATCH /comments/:id', names: 'thread', body: () => ({ body: 'x' }) },
  { route: 'DELETE /comments/:id', names: 'thread' },
  { route: 'PUT /threads/:id/follow', names: 'thread', body: () => ({ following: true }) },
  { route: 'POST /threads/:id/read', names: 'thread', body: () => ({}) },
  { route: 'POST /suggestions/:id/accept', names: 'suggestion', body: () => ({}) },
  { route: 'POST /suggestions/:id/reject', names: 'suggestion', body: () => ({}) },
  { route: 'POST /suggestions/:id/withdraw', names: 'suggestion', body: () => ({}) },
  { route: 'POST /changes/:seq/revert', names: 'seq', body: () => ({}) },
  { route: 'PATCH /later/:id', names: 'later', body: () => ({ done: true }) },
  { route: 'DELETE /later/:id', names: 'later' },
  { route: 'POST /plugins/:id/pages/:pageId/content', names: 'page', body: () => ({ markdown: 'x', mode: 'append' }) },
  // the page is named in the body
  { route: 'POST /pages', names: 'page', body: (w, x) => ({ workspaceId: w.ws, title: 'x', parentId: x }) },
  { route: 'POST /pages/from-template', names: 'page', body: (w, x) => ({ workspaceId: w.ws, templateId: w.hang.template, parentId: x }) },
  { route: 'POST /later', names: 'page', body: (_w, x) => ({ kind: 'page', pageId: x }) },
  { route: 'POST /clip', names: 'page', body: (w, x) => ({ workspaceId: w.ws, parentId: x, title: 'x', url: 'https://example.com/', markdown: 'x' }) },
  { route: 'POST /workspaces/:id/documents', names: 'page', body: (_w, x) => ({ title: 'x', markdown: 'x', parentId: x }) },
  { route: 'POST /workspaces/:id/sync/pages', names: 'page', body: (_w, x) => ({ title: 'x', kind: 'doc', markdown: 'x', parentId: x }) },
  { route: 'POST /workspaces/:id/sync/read', names: 'page', body: (_w, x) => ({ ids: [x] }) },
  { route: 'POST /workspaces/:id/templates', names: 'page', body: (_w, x) => ({ name: 'x', fromPageId: x }) },
  { route: 'POST /workspaces/:id/charts/aggregate', names: 'database', body: (_w, x) => ({ source: { type: 'collection', collectionId: x }, groupBy: { field: 'title' } }) },
  { route: 'POST /workspaces/:id/revert', names: 'seq', body: () => ({ via: 'Setup', since: '2026-01-01T00:00:00Z', expect: '0'.repeat(32) }) },
  { route: 'POST /workspaces/:id/import', names: 'page', body: () => ({}) },
  { route: 'POST /workspaces/:id/import-folder', names: 'page', body: () => ({}) },
  { route: 'POST /files', names: 'page', body: () => ({}) },
  { route: 'POST /files/move', names: 'page', body: (w, x) => ({ ids: [w.hang['ofMember.file']], from: x, to: w.id.home }) },
  { route: 'POST /files/move', names: 'page', body: (w, x) => ({ ids: [w.hang['ofMember.file']], from: w.id.ofMember, to: x }) },
  { route: 'POST /tokens', names: 'page', body: (_w, x) => ({ name: 'x', expiresInDays: 30, access: 'read', range: { kind: 'subtree', pageId: x } }) },
  { route: 'POST /agent-tokens', names: 'page', body: (_w, x) => ({ name: 'x', expiresInDays: 30, access: 'read', range: { kind: 'subtree', pageId: x } }) },
]

/** Asked elsewhere: by `reads` with bodies of their own, and as Slack asks them in pageLimitOutward.db.test.ts. */
export const READ_BY_POST = ['POST /workspaces/:id/query', 'POST /slack/w/:workspaceId/commands', 'POST /slack/w/:workspaceId/events']

/** The person's own settings, lists and connections, some of which name pages from when they saw them: asked with something they take. */
export const MINE: { route: string; body: (w: World, x: { grant: string }) => Json }[] = [
  { route: 'PATCH /me/notification-settings', body: () => ({ emailInstant: false }) },
  { route: 'PATCH /me/onboarding', body: () => ({ collapsed: true }) },
  { route: 'POST /me/onboarding/sample', body: (w) => ({ workspaceId: w.ws }) },
  { route: 'PUT /me/sidebar', body: () => ({ order: ['graph'], hidden: [] }) },
  { route: 'POST /me/workspace-groups', body: () => ({ name: 'x' }) },
  { route: 'PUT /me/workspace-order', body: (w) => ({ groupId: null, ids: [w.ws] }) },
  { route: 'PATCH /me/workspaces/:id/listing', body: () => ({ archived: false }) },
  { route: 'PUT /workspaces/:id/notification-level', body: () => ({ level: 'all' }) },
  { route: 'POST /inbox/ack', body: () => ({ cursor: '999999999' }) },
  { route: 'POST /notifications/clear', body: () => ({ read: true }) },
  { route: 'POST /notifications/read', body: () => ({ all: true }) },
  { route: 'POST /notifications/restore', body: (w) => ({ ids: [w.hang.notification] }) },
  { route: 'PATCH /tokens/:id', body: () => ({ range: { kind: 'all' } }) },
  { route: 'PATCH /oauth/grants/:id', body: () => ({ range: { kind: 'all' } }) },
  { route: 'PUT /connections/questions', body: (_w, x) => ({ connection: `grant:${x.grant}`, on: false }) },
  { route: 'POST /connections/release', body: (_w, x) => ({ connection: `grant:${x.grant}` }) },
]

/** Asked about something the member sees, these refuse in a test for a reason that has nothing to do with pages. */
export const NO_SHOWN_ANSWER: [RegExp, string][] = [
  [/^(PUT|DELETE) \/pages\/:id\/agent-instructions$|^(POST|PATCH|DELETE) \/pages\/:id\/share$|^POST \/workspaces\/:id\/revert$|^PUT \/pages\/:id\/(lock|agent-rules)$/, 'for owners and admins, who see everything'],
  [/^PUT \/pages\/:id\/collection\/fields$|^POST \/pages\/:id\/collection\/fields\/check$|^POST \/pages\/:id\/split$/, 'refused because something under it is hidden: says so without a number or a name (docs/adr/3014-*)'],
  [/^(POST|PUT|DELETE) \/pages\/:id\/collection\/sheet-sync/, 'talks to Google'],
  [/^POST \/plugins\//, 'needs an installed plugin'],
  [/^(POST|DELETE) \/pages\/:id\/claims$/, 'for connections only; as a tool: claim_section above'],
  [/^POST \/pages\/:id\/button-webhook$/, 'needs a button in the text of the page'],
  [/^PATCH \/pages\/:id\/tasks\/:blockId$|^POST \/pages\/:id\/unlinked\/|^DELETE \/pages\/:id\/(sync|invites\/:inviteId)|^POST \/pages\/:id\/(section|sections)$|^POST \/suggestions\/:id\/accept$|^POST \/workspaces\/:id\/import-folder$/, 'needs the address of something in the text as it is at that moment; it speaks of the one page only'],
]

/** What is changed here is no page, and the answer has none. */
export const NO_PAGES: [string, string[]][] = [
  ['accounts, sign-in and devices', [
    'POST /auth/2fa/disable', 'POST /auth/2fa/enable', 'POST /auth/2fa/recovery-codes', 'POST /auth/2fa/setup', 'POST /auth/change-password', 'POST /auth/forgot-password', 'POST /auth/login', 'POST /auth/login/totp', 'POST /auth/logout',
    'PATCH /auth/me/locale', 'POST /auth/oidc/link', 'POST /auth/oidc/unlink', 'POST /auth/register', 'POST /auth/reset-password', 'POST /auth/trial', 'POST /auth/verify-email', 'POST /auth/verify-email/send', 'POST /legal/consent', 'DELETE /me',
    'POST /push/subscriptions', 'DELETE /push/subscriptions', 'DELETE /push/devices/:id', 'PATCH /push/settings', 'POST /push/test', 'POST /me/ical', 'DELETE /me/ical', 'PUT /me/status', 'DELETE /me/status', 'DELETE /me/slack-links/:id',
    'POST /slack/link/confirm', 'POST /slack/link/preview',
  ]],
  ['administrators of the server: accounts, keys, addresses, plugins, backup jobs, settings', [
    'DELETE /admin/api-tokens/:id', 'POST /admin/backups/run', 'POST /admin/ip-bans', 'DELETE /admin/ip-bans/:id', 'DELETE /admin/plugins/:id', 'POST /admin/plugins/:id/approve', 'POST /admin/plugins/:id/disable', 'POST /admin/reset-requests/:id/dismiss',
    'POST /admin/signup-keys', 'DELETE /admin/signup-keys/:key', 'POST /admin/signup-keys/:key/send-invite', 'DELETE /admin/users/:id', 'PATCH /admin/users/:id', 'DELETE /admin/users/:id/2fa', 'DELETE /admin/users/:id/api-tokens',
    'PATCH /admin/users/:id/expiry', 'POST /admin/users/:id/reset-code', 'POST /admin/users/:id/send-credential', 'POST /admin/users/:id/send-verification', 'POST /admin/users/:id/temp-password', 'POST /admin/users/:id/verify',
    'PUT /admin/settings', 'POST /admin/settings/effect', 'POST /admin/settings/changes/:id/undo', 'POST /admin/settings/test/:service', 'POST /server-test/confirm', 'POST /admin/setup/close',
  ]],
  ['connections and tokens of the person', [
    'DELETE /agent-tokens/:id', 'DELETE /tokens/:id', 'POST /oauth/authorize', 'DELETE /oauth/grants/:id', 'POST /oauth/register', 'POST /oauth/token',
    'DELETE /mcp', 'POST /mcp',
  ]],
  ['groups of workspaces', ['PATCH /me/workspace-groups/:id', 'DELETE /me/workspace-groups/:id', 'POST /me/workspace-groups/:id/archive', 'PUT /me/workspace-groups/order']],
  ['owners and admins, who see every shared page', [
    'POST /ai-access-requests/:id/decide', 'POST /workspaces/:id/agent-rules', 'PATCH /agent-rules/:id', 'POST /workspaces/:id/shared/unpublish', 'POST /workspaces/:id/webhooks', 'PATCH /webhooks/:id', 'DELETE /webhooks/:id', 'POST /webhooks/:id/deliveries/:deliveryId/resend', 'POST /webhooks/:id/secret',
    'POST /webhooks/:id/test', 'PUT /workspaces/:id/slack', 'DELETE /workspaces/:id/slack', 'DELETE /workspaces/:id/slack/links/:userId', 'POST /workspaces/:id/slack/test', 'PUT /workspaces/:id/settings/agent-default-parent',
    'POST /workspaces/:id/roles', 'PATCH /roles/:id', 'DELETE /roles/:id', 'PUT /workspaces/:id/members/:userId/roles', 'POST /workspaces/:id/guests/remove', 'DELETE /workspaces/:id/permanent', 'POST /workspaces/:id/restore',
    'POST /workspaces/:id/transfer', 'POST /workspaces/:id/invite/regenerate',
  ]],
  ['the workspace itself, its members and settings', [
    'POST /workspaces', 'POST /workspaces/join', 'PATCH /workspaces/:id', 'DELETE /workspaces/:id', 'POST /workspaces/:id/members', 'DELETE /workspaces/:id/members/:userId', 'PATCH /workspaces/:id/members/:userId', 'PATCH /workspaces/:id/settings',
    'PUT /workspaces/:id/root-sort', 'POST /workspaces/:id/agent-connections/release', 'POST /workspaces/:id/agent-include', 'PUT /workspaces/:id/agent-policy', 'POST /workspaces/:id/agents/blocks', 'DELETE /workspaces/:id/agents/blocks/:blockId',
    'PUT /workspaces/:id/settings/agent-ink', 'PUT /workspaces/:id/settings/agent-taint', 'PUT /workspaces/:id/settings/agent-uploads', 'PUT /workspaces/:id/settings/two-factor',
  ]],
  ['templates: copies of their own, not pages (made from a hidden page: PROBED)', ['DELETE /templates/:id', 'POST /workspaces/:id/templates/import']],
  ['under a secret address: public links and forms, none of a limited page; an invitation, answered only to whom it was sent and never under a limit (pageLimitReview.db.test.ts)', ['POST /public/:token/unlock', 'POST /public/forms/:token', 'POST /page-invites/:token/accept']],
  ['adds a line to the Tasks page that everyone sees, or makes one', ['POST /workspaces/:id/tasks']],
  ['the storage of a plugin', ['PUT /plugins/:id/storage/:key', 'DELETE /plugins/:id/storage/:key']],
]

/** Messages on the collaboration socket. None carries a title or a text. */
export const SOCKET_MESSAGES: Record<string, string> = {
  access: 'the workspace whose pages have to be read again, to the person',
  changed: 'to the person: which of their lists to ask for again; the list of pages only when a page changed that they see or saw (docs/adr/3126-*), and the ids of databases they have open, by the same rule for the rows (docs/adr/3183-*)',
  comments: 'on the page itself, to those who have it open',
  gen: 'on the page itself',
  ink: 'on the page itself',
  live: 'to a new connection: the kinds of change it will be told of',
  notifications: 'to the person: the bell has something new',
  schema: 'on the page itself',
  stored: 'on the page itself, to the one who asked: how far its edits are in the database, as counters',
  sections: 'on the page itself, to members',
  suggestions: 'on the page itself',
  votes: 'to people who have just read the database: its id',
  workspaces: 'to the person: their list of workspaces is another one; nothing else in it, no name and no id (workspaceListNotice.db.test.ts)',
}

/** Where mail is sent: file → number of calls, and what it says of pages. */
export const MAILS: Record<string, [number, string]> = {
  'notify/mailer.ts': [2, 'notifications, looked through again at the time of sending (pageLimitOutward.db.test.ts)'],
  'routes/pageAccess.ts': [1, 'an invitation to a page, written by someone who decides about it'],
  'routes/auth.ts': [2, 'no page'],
  'routes/admin.ts': [4, 'no page'],
  'backup/monitor.ts': [1, 'no page'],
}

/** Events that go to a webhook, and to Slack: all of them are tried in pageLimitOutward.db.test.ts. */
export const HOOK_EVENTS = ['agent_digest', 'assigned', 'comment', 'mention', 'page_created', 'page_updated', 'reminder', 'review_due']
export const SLACK_EVENTS = ['assigned', 'digest', 'mention', 'reply', 'suggestion']

/** MCP tools with arguments that name a hidden page (or one that never was). The ones that read: sweepKit.ts `toolCalls`. */
export const TOOLS_BY_ID: Record<string, ((w: World, x: string) => Json) | string> = {
  create_page: (w, x) => ({ workspaceId: w.ws, title: 'x', markdown: 'x', parentId: x }),
  import_folder: (w, x) => ({ workspaceId: w.ws, parentId: x, folderName: 'x', files: [{ path: 'a.md', markdown: 'x' }] }),
  import_zip: (w, x) => ({ workspaceId: w.ws, parentId: x, base64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' }),
  update_page: (_w, x) => ({ pageId: x, markdown: 'x', mode: 'append' }),
  move_page: (_w, x) => ({ pageId: x, parentId: null }),
  trash_page: (_w, x) => ({ pageId: x }),
  restore_page: (_w, x) => ({ pageId: x }),
  rename_page: (_w, x) => ({ pageId: x, title: 'x' }),
  set_page: (_w, x) => ({ pageId: x, icon: null }),
  split_page: (_w, x) => ({ pageId: x }),
  create_from_template: (w, x) => ({ workspaceId: w.ws, template: 'meeting', title: 'x', parentId: x }),
  create_collection: (w, x) => ({ workspaceId: w.ws, title: 'x', fields: [], parentId: x }),
  create_chart: (w, x) => ({ pageId: w.id.home, collectionId: x, kind: 'bar', groupBy: 'Note' }),
  create_view: (_w, x) => ({ collectionId: x, name: 'x', type: 'table' }),
  create_row: (_w, x) => ({ collectionId: x, title: 'x' }),
  create_rows: (_w, x) => ({ collectionId: x, rows: [{ title: 'x' }] }),
  update_row: (_w, x) => ({ rowId: x, props: { Note: 'x' } }),
  update_fields: (_w, x) => ({ collectionId: x, fields: [] }),
  add_comment: (_w, x) => ({ pageId: x, body: 'x', options: ['yes', 'no'] }),
  reply_comment: (w) => ({ threadId: w.hang['pay.thread'], body: 'x' }),
  resolve_comment: (w) => ({ threadId: w.hang['pay.thread'] }),
  patch_section: (_w, x) => ({ pageId: x, section: '1', markdown: 'x', mode: 'append' }),
  patch_sections: (_w, x) => ({ pageId: x, edits: [{ section: '1', markdown: 'x', mode: 'append' }] }),
  claim_section: (_w, x) => ({ pageId: x, section: '1' }),
  release_section: (_w, x) => ({ pageId: x, section: '1' }),
  restore_version: (w, x) => ({ pageId: x, versionId: w.hang.snapshot ?? w.ws }),
  upload_file: (_w, x) => ({ pageId: x, name: 'x.txt', text: 'x' }),
  withdraw_suggestion: (w) => ({ id: w.hang['pay.suggestion'] }),
  read_file: (w) => ({ fileId: w.hang['pay.file'] }),
  read_ink: (_w, x) => ({ pageId: x }),
  diff_versions: (w, x) => ({ pageId: x, from: w.hang.snapshot ?? w.ws }),
  ack: 'notifications of the person, by a cursor',
  create_workspace: 'no page',
}
