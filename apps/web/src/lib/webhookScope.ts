import type { WebhookDTO, WebhookEvent } from '@inkling/shared'

// The scope form of a webhook (docs/adr/2600-*): the workspace, a page or a section. The form keeps the
// chosen page while the kind is switched; the server takes a target or null.

export interface WebhookScope {
  kind: 'workspace' | 'page' | 'section'
  pageId: string | null
  /** Heading block id; used by kind 'section' only. */
  blockId: string | null
  /** Subpages too; used by kind 'page' only. */
  subtree: boolean
}

export const WORKSPACE_SCOPE: WebhookScope = { kind: 'workspace', pageId: null, blockId: null, subtree: false }

export function scopeOfTarget(target: WebhookDTO['target']): WebhookScope {
  if (!target) return WORKSPACE_SCOPE
  return { kind: target.blockId ? 'section' : 'page', pageId: target.pageId, blockId: target.blockId, subtree: target.subtree }
}

/** The target to send, or what is still to be chosen. */
export function targetOfScope(s: WebhookScope): { pageId: string; subtree: boolean; blockId: string | null } | null | 'page' | 'section' {
  if (s.kind === 'workspace') return null
  if (!s.pageId) return 'page'
  if (s.kind === 'page') return { pageId: s.pageId, subtree: s.subtree, blockId: null }
  return s.blockId ? { pageId: s.pageId, subtree: false, blockId: s.blockId } : 'section'
}

/**
 * The events a scope takes, from the ones ticked before: a section takes changes only, a page starts
 * with changes ticked, the workspace has none (and falls back to the defaults when nothing is left).
 */
export function eventsForScope(events: WebhookEvent[], kind: WebhookScope['kind']): WebhookEvent[] {
  if (kind === 'section') return ['page_updated']
  if (kind === 'page') return events.includes('page_updated') ? events : [...events, 'page_updated']
  const rest = events.filter((e) => e !== 'page_updated')
  return rest.length > 0 ? rest : ['mention', 'comment']
}
