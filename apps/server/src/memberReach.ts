import { sql } from 'drizzle-orm'
import { db } from './db/index'
import { pageInRangeSql, currentRange } from './tokenRange'
import { seesPageSql } from './sight'

/**
 * Which people a connection may name (docs/adr/2766-*). Emails go to signed-in people in the web app only;
 * a bearer request gets names. One limited to a page tree gets the names it can meet there anyway, with
 * the ids its person cells need: itself, and whoever made, owns, last edited, commented on, is
 * assigned in, voted with their name on or is mentioned in a page of that tree.
 *
 * null = everyone in the workspace (no page-tree limit). `exec`: the transaction of a caller that is in one.
 */
export async function peopleInReach(workspaceId: string, userId: string, exec: Pick<typeof db, 'execute'> = db): Promise<Set<string> | null> {
  if (currentRange(userId)?.kind !== 'subtree') return null
  const rows = (await exec.execute(sql`
    WITH inside AS MATERIALIZED (
      SELECT p.id, p.parent_id, p.created_by, p.owner_id, p.edited_by, p.props::text AS props FROM pages p
       WHERE p.workspace_id = ${workspaceId} AND p.deleted_at IS NULL
         AND ${seesPageSql(sql`p`, userId)}
         AND ${pageInRangeSql(sql`p.id`, sql`p.workspace_id`, userId)}
    )
    SELECT m.user_id AS id FROM workspace_members m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ${workspaceId}
       AND (m.user_id = ${userId}
         OR EXISTS (SELECT 1 FROM inside i WHERE m.user_id IN (i.created_by, i.owner_id, i.edited_by) OR strpos(i.props, m.user_id::text) > 0)
         OR EXISTS (SELECT 1 FROM comments c JOIN inside i ON i.id = c.page_id WHERE c.author_id = m.user_id)
         OR EXISTS (SELECT 1 FROM row_votes v JOIN inside i ON i.id = v.page_id AND i.parent_id = v.collection_id JOIN collections c ON c.page_id = v.collection_id
                     WHERE v.user_id = m.user_id AND NOT v.hidden
                       AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.fields) f
                                    WHERE f->>'id' = v.field_id AND f->>'type' = 'votes' AND coalesce(f->'votes'->>'anonymous', 'false') <> 'true'))
         OR (trim(u.name) <> '' AND EXISTS (SELECT 1 FROM page_texts t JOIN inside i ON i.id = t.page_id WHERE strpos(t.text, '@' || trim(u.name)) > 0)))
  `)) as unknown as { id: string }[]
  return new Set(rows.map((r) => r.id))
}
