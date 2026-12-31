import { sql } from 'drizzle-orm'
import { pageLimitedSql } from '../tokenRange'
import type { FastifyInstance } from 'fastify'
import type { WorkspaceUsageDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { idParam, requireMembership } from '../helpers'
import { limits } from '../limits'
import { fileStorageSql, storageLimitBytes } from './room'
import { recountWorkspaceStorage } from './storage'

/** The usage route recounts storage when the cached count is older than this (limit set). */
export const USAGE_RECOUNT_MS = 60_000

/**
 * GET /api/workspaces/:id/usage (members, docs/adr/2506-*): members, pages (trash included), storage
 * and file bytes, and the limits that apply. The cached count is used, recounted first when older than
 * a minute (with or without a storage limit), so deleting files and opening the settings is enough to
 * edit again, and a server without limits counts a workspace at most once a minute.
 */
/**
 * What a person or a connection that sees part of the workspace is told: the pages it sees with their bodies and files, not the totals,
 * which would say how much there is besides (docs/adr/2761-*). The limits are the workspace's. null: it sees everything.
 */
async function visibleUsage(workspaceId: string, userId: string): Promise<{ pages: number; storageBytes: number; fileBytes: number } | null> {
  const seen = await pageLimitedSql(sql`p.id`, userId)
  if (!seen) return null
  const [r] = (await db.execute(sql`
    WITH p AS MATERIALIZED (SELECT p.id FROM pages p WHERE p.workspace_id = ${workspaceId} AND ${seen})
    SELECT (SELECT count(*)::int FROM p) AS pages,
           (SELECT coalesce(sum(octet_length(d.state)), 0)::bigint FROM page_docs d WHERE d.page_id IN (SELECT p.id FROM p)) AS docs,
           (SELECT coalesce(sum(${fileStorageSql(sql`f.size`)}), 0)::bigint FROM files f WHERE f.workspace_id = ${workspaceId} AND f.page_id IN (SELECT p.id FROM p)) AS files
  `)) as unknown as { pages: number; docs: string | number; files: string | number }[]
  return { pages: r.pages, storageBytes: Number(r.docs) + Number(r.files), fileBytes: Number(r.files) }
}

export async function workspaceUsage(workspaceId: string, userId?: string): Promise<WorkspaceUsageDTO> {
  const part = userId ? await visibleUsage(workspaceId, userId) : null
  const [r] = (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM workspace_members WHERE workspace_id = ${workspaceId}) AS members,
           (SELECT count(*)::int FROM pages WHERE workspace_id = ${workspaceId}) AS pages,
           (storage_checked_at IS NULL OR storage_checked_at < now() - make_interval(secs => ${USAGE_RECOUNT_MS / 1000})) AS stale
      FROM workspaces WHERE id = ${workspaceId}
  `)) as unknown as { members: number; pages: number; stale: boolean }[]
  const storageLimit = storageLimitBytes()
  let storageBytes: number
  let fileBytes: number
  // The full count reads every member-grown column of the workspace: at most once a minute per
  // workspace, with or without a limit (the settings screen asks on every visit).
  if (r?.stale) {
    ;({ total: storageBytes, fileBytes } = await recountWorkspaceStorage(workspaceId))
  } else {
    const [c] = (await db.execute(sql`
      SELECT storage_bytes AS used, (SELECT coalesce(sum(${fileStorageSql(sql`size`)}), 0) FROM files WHERE workspace_id = ${workspaceId})::bigint AS files
        FROM workspaces WHERE id = ${workspaceId}
    `)) as unknown as { used: string | number; files: string | number }[]
    storageBytes = Number(c?.used ?? 0)
    fileBytes = Number(c?.files ?? 0)
  }
  return {
    members: r?.members ?? 0,
    pages: r?.pages ?? 0,
    storageBytes,
    fileBytes,
    ...part,
    limits: {
      ...(limits.membersPerWorkspace != null ? { members: limits.membersPerWorkspace } : {}),
      ...(limits.pagesPerWorkspace != null ? { pages: limits.pagesPerWorkspace } : {}),
      ...(storageLimit != null ? { storageBytes: storageLimit } : {}),
    },
  }
}

export function registerUsageRoute(api: FastifyInstance): void {
  api.get('/workspaces/:id/usage', { preHandler: requireUser }, async (req): Promise<WorkspaceUsageDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    return workspaceUsage(id, user.id)
  })
}
