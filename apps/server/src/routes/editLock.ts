import { CAP_APPEND } from '../aiRules'
import { and, isNull, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { setAgentInstructionSchema, setPageLockSchema } from '@inkling/shared'
import type { AgentInstructionListDTO, InjectionRule, SuspiciousSectionsDTO } from '@inkling/shared'
import { INJECTION_RULES } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { forbidden, notFound } from '../errors'
import { isLargePage, stateBytesV1Sql } from '../context/largePage'
import { idParam, requireMembership } from '../helpers'
import { twoFactorBlockedSql } from '../twoFactorPolicy'
import { findVisiblePage, visibleTo } from '../pageDto'
import { liveWorkspace } from '../workspaceLive'
import { agentAllowedSql } from '../agentAccess'
import { demotionIn, recordFlaggedPages } from '../agentTaint'
import { aclColumns, toAcl } from '../aclVersion'
import { actorFor, CAP_COMMENT, CAP_EDIT, CAP_SUGGEST, capsFor, pageLockStatus, setPageLock } from '../editLock'
import { effectivePolicies } from '../autoAccept'
import {
  applicableInstructions,
  instructionBundle,
  instructionRows,
  removeInstruction,
  setInstruction,
  toInstructionDTO,
} from '../agentInstructions'
import { noteRulesGiven, rulesFor } from '../agentRules'

/**
 * Edit lock and agent instruction routes (docs/adr/0970-*, 0975-*).
 *
 *   GET    /pages/:id/lock                       lock status for the caller (people and agents)
 *   PUT    /pages/:id/lock                       set/unset the page's own lock (web app only)
 *   PUT    /pages/:id/agent-instructions         designate as instructions (owners/admins, web app only)
 *   DELETE /pages/:id/agent-instructions         remove the designation
 *   GET    /workspaces/:id/agent-instructions    list (any member)
 *   GET    /workspaces/:id/agent-instructions/bundle?forPageId=   bodies for get_instructions
 *   GET    /pages/agent-context?ids=…            per page: can (read/comment/edit) + provenance, and
 *                                                the instruction titles that apply (MCP read tools)
 *
 * Lock and designation changes are browser-session only: an agent never edits its own fence (the
 * MCP server has no tool for them either).
 */

async function requireSessionUser(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Edit locks and agent instructions are changed in the web app only')
}

const idsQuerySchema = z.object({
  ids: z
    .string()
    .transform((s) => [...new Set(s.split(',').map((x) => x.trim()).filter(Boolean))])
    .pipe(z.array(z.uuid().toLowerCase()).min(1).max(50)),
})
const bundleQuerySchema = z.object({ forPageId: z.uuid().toLowerCase().optional() })
const contextQuerySchema = idsQuerySchema.extend({ read: z.enum(['0', '1']).optional() })

/** Stored heuristic flags per (page, anchor), rules in canonical order. Reads page_chunks only. */
export async function suspiciousSections(pageIds: string[]): Promise<Map<string, { anchor: string; headingPath: string; rules: InjectionRule[] }[]>> {
  const out = new Map<string, { anchor: string; headingPath: string; rules: InjectionRule[] }[]>()
  if (!pageIds.length) return out
  const rows = (await db.execute(sql`
    SELECT page_id AS "pageId", anchor, min(ord) AS ord, min(heading_path) AS "headingPath",
           array_agg(DISTINCT r) AS rules
      FROM page_chunks, unnest(suspicious) AS r
     WHERE page_id = ANY(${`{${pageIds.join(',')}}`}::uuid[]) AND cardinality(suspicious) > 0
     GROUP BY page_id, anchor
     ORDER BY page_id, min(ord)
  `)) as unknown as { pageId: string; anchor: string; headingPath: string; rules: string[] }[]
  for (const r of rows) {
    const list = out.get(r.pageId) ?? []
    list.push({ anchor: r.anchor, headingPath: r.headingPath, rules: INJECTION_RULES.filter((x) => r.rules.includes(x)) })
    out.set(r.pageId, list)
  }
  return out
}

async function guardPage(req: FastifyRequest) {
  const user = getUser(req)
  const id = idParam(req.params)
  const page = await findVisiblePage(id, user.id)
  if (!page) throw notFound()
  const role = await requireMembership(page.workspaceId, user.id)
  return { user, page, role }
}

export interface AgentContextDTO {
  pages: {
    id: string
    /** e.g. "read,comment,edit" for the caller (agent rules apply to MCP requests). */
    can: string
    createdBy: string | null
    /** Last logged change: editor name and agent client (null name = live web typing). */
    lastEdit: { name: string | null; via: string | null } | null
    /** When: the last logged change, else the page's own updated_at (the log is pruned; docs/adr/2871-*). */
    editedAt?: string
    /** Sections whose indexed text matched injection heuristics (docs/adr/0977-*), by anchor. */
    suspicious: { anchor: string; rules: string[] }[]
    /** Stored state ≥ 1 MiB or indexed body ≥ 50k tokens (docs/adr/1043-*): tools add a read-by-section hint. */
    large: boolean
  }[]
  /** Instructions that apply to any of the pages, in output order (titles only). */
  applies: { pageId: string; title: string; mode: string }[]
}

/**
 * Per-page facts for MCP tool output (GET /pages/agent-context and, without the HTTP round trip,
 * mcpTools/agentContext.ts — docs/adr/1070-*). Must run in the caller's agent scope (runAsAgent) so
 * agent blocks and agent lock rules apply. `ids`: at most 50 page ids, output follows their order.
 * The workspace access version read with the pages keys the lock-chain and instruction caches
 * (docs/adr/1071-*).
 */
export async function agentContextFor(
  userId: string,
  ids: string[],
  /** read: content is being handed over; anchors: only these sections were (a section read, 0.24.1) */
  opts: { read?: boolean; anchors?: { pageId: string; anchor: string }[] } = {},
): Promise<AgentContextDTO> {
  if (!ids.length) return { pages: [], applies: [] }
  const acl = aclColumns(sql`pages.workspace_id`)
  // Visible, live pages in live workspaces the caller belongs to (and that do not block this agent).
  const rows = (await db.execute(sql`
    SELECT pages.id, pages.workspace_id AS "workspaceId", pages.kind, m.role,
           cu.name AS "createdBy", lc.seq IS NOT NULL AS "hasChange",
           coalesce(lc.changed_at, pages.updated_at) AS "editedAt",
           au.name AS "editorName",
           -- a page an agent created through an import (create_page with Markdown): its page_added row
           -- gets the client name from a queued relabel that the change-log consumer may apply a pass
           -- later (docs/adr/1005-*); pages.created_via commits with that entry, so the creator's row
           -- never reads as a person's in between. Someone else's row keeps its own (empty) via.
           coalesce(lc.via_client, CASE WHEN lc.kind = 'page_added' AND lc.actor_id = pages.created_by THEN pages.created_via END) AS "via",
           (SELECT ${stateBytesV1Sql()} FROM page_docs d WHERE d.page_id = pages.id) AS "stateBytes",
           (SELECT sum(c.token_estimate) FROM page_chunks c WHERE c.page_id = pages.id) AS "tokens",
           ${acl.version} AS "aclVersion", ${acl.hasLocks} AS "hasLocks"
      FROM pages
      JOIN workspace_members m ON m.workspace_id = pages.workspace_id AND m.user_id = ${userId}
      LEFT JOIN workspace_acl_versions a ON a.workspace_id = pages.workspace_id
      LEFT JOIN users cu ON cu.id = pages.created_by
      LEFT JOIN LATERAL (
        SELECT c.seq, c.actor_id, c.via_client, c.kind, c.changed_at FROM page_changes c WHERE c.page_id = pages.id ORDER BY c.seq DESC LIMIT 1
      ) lc ON true
      LEFT JOIN users au ON au.id = lc.actor_id
     WHERE pages.id = ANY(${`{${ids.join(',')}}`}::uuid[])
       AND ${and(isNull(pages.deletedAt), visibleTo(userId), liveWorkspace(pages.workspaceId), agentAllowedSql(pages.workspaceId))}
       -- a workspace whose 2FA requirement blocks the caller is left out (docs/adr/1112-*, 1300-*)
       AND NOT ${twoFactorBlockedSql(pages.workspaceId, userId)}
  `)) as unknown as {
    id: string
    workspaceId: string
    kind: string
    role: 'owner' | 'admin' | 'member'
    createdBy: string | null
    hasChange: boolean
    editedAt: string | Date
    editorName: string | null
    via: string | null
    stateBytes: number | string | null
    tokens: number | string | null
    aclVersion: number | string
    hasLocks: boolean
  }[]
  const byId = new Map(rows.map((r) => [r.id, r]))
  const ordered = ids.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => !!r)
  const aclOf = new Map(ordered.map((r) => [r.id, toAcl(r.workspaceId, r.aclVersion, r.hasLocks)]))
  // Caps per page with the caller's role in that page's workspace (no walk without locks, cached chains otherwise).
  const caps = new Map<string, number>()
  for (const role of new Set(ordered.map((r) => r.role))) {
    const subset = ordered.filter((r) => r.role === role).map((r) => r.id)
    for (const [k, v] of await capsFor(db, subset, actorFor(userId, role), aclOf)) caps.set(k, v)
  }
  const versions = new Map(ordered.map((r) => [r.workspaceId, Number(r.aclVersion)]))
  const applies = await applicableInstructions(
    ordered.map((r) => ({ id: r.id, workspaceId: r.workspaceId })),
    versions,
  )
  // How an agent's body edits land (docs/adr/1544-*): direct, auto-accept rules, or review.
  const policies = await effectivePolicies(ordered.map((r) => ({ id: r.id, workspaceId: r.workspaceId })))
  const flags = await suspiciousSections(ordered.map((r) => r.id))
  // Flagged content handed to a connection makes it suggest-only for a while (docs/adr/0977-*, 2040-*).
  // A section read counts only a flag in the section handed over, as for API tokens (0.24.1).
  if (opts.read && flags.size) await recordFlaggedPages([...flags.keys()], opts.anchors)
  // Where this connection is suggest-only now, its edits land as suggestions (docs/adr/2041-*).
  const demoted = new Set<string>()
  for (const ws of new Set(ordered.map((r) => r.workspaceId))) if (await demotionIn(ws)) demoted.add(ws)
  return {
    pages: ordered.map((r) => {
      const c = caps.get(r.id) ?? 0
      return {
        id: r.id,
        // 'suggest': edits become suggestions under an "agents: suggestions only" lock (docs/adr/1532-*)
        // under an "auto"/"review" policy edits become suggestions: 'suggest' (+ 'auto' when rules may accept them)
        can: (() => {
          const level = demoted.has(r.workspaceId) ? 'review' : (policies.get(r.id)?.level ?? 'direct')
          // A database takes no suggestions (docs/adr/2610-*): under a policy an agent may still add rows,
          // properties and views; a suggest-only connection or an agents lock may write nothing there.
          if (r.kind === 'collection' && level !== 'direct') {
            return ['read', ...(c & CAP_COMMENT ? ['comment'] : []), ...(c & CAP_EDIT && !demoted.has(r.workspaceId) ? ['add'] : [])].join(',')
          }
          // AI level 'append' (docs/adr/2762-*): 'add' = new sub-pages or rows, and text at the end of the page
          if (c & CAP_APPEND && !(c & CAP_EDIT)) return ['read', ...(c & CAP_COMMENT ? ['comment'] : []), ...(demoted.has(r.workspaceId) ? [] : ['add'])].join(',')
          const edit = c & CAP_EDIT && level === 'direct' ? ['edit'] : c & (CAP_EDIT | CAP_SUGGEST) ? ['suggest', ...(level === 'auto' ? ['auto'] : [])] : []
          return ['read', ...(c & CAP_COMMENT ? ['comment'] : []), ...edit].join(',')
        })(),
        createdBy: r.createdBy,
        lastEdit: r.hasChange ? { name: r.editorName, via: r.via } : null,
        editedAt: new Date(r.editedAt).toISOString(),
        suspicious: (flags.get(r.id) ?? []).map((f) => ({ anchor: f.anchor, rules: f.rules })),
        large: isLargePage(Number(r.stateBytes ?? 0), Number(r.tokens ?? 0)),
      }
    }),
    applies: applies.map((a) => ({ pageId: a.pageId, title: a.title, mode: a.mode })),
  }
}

export async function registerEditLockRoutes(app: FastifyInstance): Promise<void> {
  app.get('/pages/:id/lock', { preHandler: requireUser }, async (req) => {
    // Guests read their own rights here (canEdit/canComment/level) for the page view (docs/adr/1252-*).
    const user = getUser(req)
    const page = await findVisiblePage(idParam(req.params), user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id, { guests: true })
    return pageLockStatus(page.id, actorFor(user.id, role))
  })

  app.put('/pages/:id/lock', { preHandler: requireSessionUser }, async (req) => {
    const { user, page, role } = await guardPage(req)
    const body = setPageLockSchema.parse(req.body)
    await setPageLock(page.id, user, role, body)
    return pageLockStatus(page.id, actorFor(user.id, role))
  })

  app.put('/pages/:id/agent-instructions', { preHandler: requireSessionUser }, async (req) => {
    const { user, page, role } = await guardPage(req)
    const body = setAgentInstructionSchema.parse(req.body)
    await setInstruction(page.id, user, role, body)
    return pageLockStatus(page.id, actorFor(user.id, role))
  })

  app.delete('/pages/:id/agent-instructions', { preHandler: requireSessionUser }, async (req) => {
    const { user, page, role } = await guardPage(req)
    await removeInstruction(page.id, user, role)
    return pageLockStatus(page.id, actorFor(user.id, role))
  })

  app.get('/workspaces/:id/agent-instructions', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    const dto: AgentInstructionListDTO = { instructions: (await instructionRows([id])).map(toInstructionDTO) }
    return dto
  })

  app.get('/workspaces/:id/agent-instructions/bundle', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    const { forPageId } = bundleQuerySchema.parse(req.query)
    let forPage: { id: string; workspaceId: string } | null = null
    if (forPageId) {
      const p = await findVisiblePage(forPageId, user.id)
      if (!p || p.workspaceId !== id) throw notFound()
      forPage = { id: p.id, workspaceId: p.workspaceId }
    }
    const rules = await rulesFor(id, user.id, forPage?.id ?? null)
    await noteRulesGiven(user, rules)
    return instructionBundle(id, forPage, rules)
  })

  app.get('/pages/:id/suspicious', { preHandler: requireUser }, async (req) => {
    const { page } = await guardPage(req)
    const dto: SuspiciousSectionsDTO = { pageId: page.id, sections: (await suspiciousSections([page.id])).get(page.id) ?? [] }
    return dto
  })

  app.get('/pages/agent-context', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const { ids, read } = contextQuerySchema.parse(req.query)
    return agentContextFor(user.id, ids, { read: read === '1' })
  })
}
