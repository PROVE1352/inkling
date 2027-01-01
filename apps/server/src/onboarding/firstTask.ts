import { sql } from 'drizzle-orm'
import { comesAfterField, comesAfterOf, taskBoardOf, taskStateOf } from '@inkling/shared'
import type { CollectionField, FirstTaskDTO, TaskState } from '@inkling/shared'
import { runAsAi } from '../aiScope'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { visibleTo } from '../pageDto'
import { ROW_ANCHOR } from '../rowClaims'

/** Boards looked at, those changed last first, and rows of each. */
const MAX_BOARDS = 10
const MAX_ROWS = 1_000

interface Row {
  id: string
  props: Record<string, unknown>
  claimed: boolean
}

/**
 * A board of the workspace with a task an AI could start now: to do, with nobody at it, and nothing before it that is not done
 * (docs/adr/3270-*). Read as the person's AI would (pages hidden from AI are left out), because the sentence made of it is for the AI.
 */
export function firstTask(workspaceId: string, userId: string): Promise<FirstTaskDTO> {
  return runAsAi({ userId, hidden: undefined }, async () => {
    const boards = (await db.execute(sql`
      SELECT ${pages.id} AS id, ${pages.title} AS title, c.fields FROM collections c JOIN pages ON ${pages.id} = c.page_id
       WHERE ${pages.workspaceId} = ${workspaceId} AND ${pages.deletedAt} IS NULL AND c.fields @> '[{"type":"uniqueId"}]'::jsonb AND ${visibleTo(userId)}
       ORDER BY (SELECT max(r.updated_at) FROM pages r WHERE r.parent_id = c.page_id AND r.deleted_at IS NULL) DESC NULLS LAST, ${pages.id}
       LIMIT ${MAX_BOARDS * 3}
    `)) as unknown as { id: string; title: string; fields: CollectionField[] }[]
    for (const b of boards.filter((x) => x.title.trim() && taskBoardOf(x.fields, x.id)).slice(0, MAX_BOARDS)) {
      const rows = (await db.execute(sql`
        SELECT ${pages.id} AS id, ${pages.props} AS props,
               EXISTS (SELECT 1 FROM section_leases l WHERE l.page_id = ${pages.id} AND l.anchor = ${ROW_ANCHOR} AND l.expires_at > now()) AS claimed
          FROM pages WHERE ${pages.parentId} = ${b.id} AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}
         ORDER BY ${pages.updatedAt} DESC, ${pages.id} LIMIT ${MAX_ROWS}
      `)) as unknown as Row[]
      if (hasFreeTask(b.fields, b.id, rows)) return { board: { id: b.id, title: b.title } }
    }
    return { board: null }
  })
}

export function hasFreeTask(fields: CollectionField[], boardId: string, rows: Row[]): boolean {
  const board = taskBoardOf(fields, boardId)
  if (!board) return false
  const people = fields.filter((f) => f.type === 'person')
  const after = comesAfterField(fields, boardId)
  const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : !!v)
  const stateOf = (r: Row): TaskState => taskStateOf(board.status.options?.find((o) => o.id === r.props?.[board.status.id]))
  // a decision is a line of the board, not a task (docs/adr/3132-*)
  const tasks = rows.filter((r) => !(board.decision && filled(r.props?.[board.decision.id]) && !r.props?.[board.status.id]))
  const open = new Set(tasks.filter((r) => stateOf(r) !== 'done').map((r) => r.id))
  return tasks.some(
    (r) =>
      stateOf(r) === 'todo' &&
      !r.claimed &&
      !people.some((f) => filled(r.props?.[f.id])) &&
      !(after && comesAfterOf(r.props ?? {}, after).some((id) => open.has(id))),
  )
}
