/**
 * Automatic values of collection rows (docs/adr/2140-*, 2141-*): created / edited time, created /
 * edited by and the unique ID come from the row's page columns, never from props. Every reader that
 * serves rows fills them in, in JS (`fillAuto`) or in SQL (`autoPropsSql`), so sort, filter,
 * group, charts and formulas read them from props like stored values.
 */
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { fillAutoProps, isAutoFieldType, viaPropKey, votedPropKey } from '@inkling/shared'
import type { AutoSource, CollectionField } from '@inkling/shared'
import { currentConnectionKey } from '../agentAccess'
import type { db } from '../db/index'
import { pages } from '../db/schema'
import { fillVotes, type VotesFor } from '../voteRead'

/** Drizzle select columns the automatic values need. */
export const autoSourceColumns = {
  createdAt: pages.createdAt,
  updatedAt: pages.updatedAt,
  createdBy: pages.createdBy,
  createdVia: pages.createdVia,
  editedBy: pages.editedBy,
  editedVia: pages.editedVia,
  rowNumber: pages.rowNumber,
} as const

export function autoFields(fields: CollectionField[]): CollectionField[] {
  return fields.filter((f) => isAutoFieldType(f.type))
}

/**
 * Fill the automatic values into rows (in place) from the page columns they were read with (`src`, same order).
 * The votes are no page column: they are read here, for these rows, when the database has a votes property.
 * `votes` says what this reader may see of them; rows made in this request ('new') have none.
 */
export async function fillAuto(
  fields: CollectionField[],
  rows: { id: string; props: Record<string, unknown> }[],
  src: AutoSource[],
  votes: VotesFor | 'new',
  exec?: Pick<typeof db, 'execute'>,
): Promise<void> {
  const auto = autoFields(fields)
  if (!auto.length) return
  rows.forEach((r, i) => {
    if (src[i]) fillAutoProps(auto, r.props, src[i])
  })
  if (votes !== 'new') await fillVotes(auto, rows, votes, exec)
}

const isoSql = (col: SQL) => sql`to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * Raw-SQL select list of the page columns fillAutoProps reads, named as AutoSource (timestamps as the
 * same ISO UTC text autoPropsSql writes), for a statement whose rows are filled in JS afterwards.
 */
export function autoSourceSelectSql(): SQL {
  const c = autoSourceColumns
  return sql`${isoSql(sql`${c.createdAt}`)} AS "createdAt", ${isoSql(sql`${c.updatedAt}`)} AS "updatedAt",
    ${c.createdBy} AS "createdBy", ${c.createdVia} AS "createdVia", ${c.editedBy} AS "editedBy",
    ${c.editedVia} AS "editedVia", ${c.rowNumber} AS "rowNumber"`
}

/**
 * jsonb object of the automatic values of `fields` for the unaliased `pages` row (or a derived table
 * named pages), the same values fillAutoProps serves (an empty one as JSON null); `'{}'` when there
 * are none. Use as `props || <this>`. `viewerId`: their own vote comes next to the count of a votes property,
 * for the filter "my vote", only where the answer goes to that person (a connection is not told its person's hidden
 * one, docs/adr/2902-*).
 */
export function autoPropsSql(fields: CollectionField[], viewerId: string | null = null): SQL {
  const auto = autoFields(fields)
  if (!auto.length) return sql`'{}'::jsonb`
  const c = autoSourceColumns
  const by = (f: CollectionField) => (f.type === 'createdBy' ? sql`${c.createdBy}::text` : sql`coalesce(${c.editedBy}, ${c.createdBy})::text`)
  const via = (f: CollectionField) =>
    f.type === 'createdBy' ? sql`${c.createdVia}` : sql`(CASE WHEN ${c.editedBy} IS NOT NULL THEN ${c.editedVia} ELSE ${c.createdVia} END)`
  const pairs: SQL[] = []
  for (const f of auto) {
    switch (f.type) {
      case 'createdTime':
        pairs.push(sql`${f.id}::text, ${isoSql(sql`${c.createdAt}`)}`)
        break
      case 'editedTime':
        pairs.push(sql`${f.id}::text, ${isoSql(sql`${c.updatedAt}`)}`)
        break
      case 'createdBy':
      case 'editedBy':
        pairs.push(sql`${f.id}::text, ${by(f)}`)
        pairs.push(sql`${viaPropKey(f.id)}::text, ${via(f)}`)
        break
      case 'uniqueId':
        pairs.push(sql`${f.id}::text, ${c.rowNumber}`)
        break
      case 'votes':
        pairs.push(sql`${f.id}::text, (SELECT count(*)::int FROM row_votes v WHERE v.page_id = "pages"."id" AND v.collection_id = "pages"."parent_id" AND v.field_id = ${f.id})`)
        pairs.push(
          viewerId
            ? sql`${votedPropKey(f.id)}::text, (SELECT true FROM row_votes v WHERE v.page_id = "pages"."id" AND v.collection_id = "pages"."parent_id" AND v.field_id = ${f.id} AND v.user_id = ${viewerId}::uuid${currentConnectionKey() ? sql` AND NOT v.hidden` : sql``})`
            : sql`${votedPropKey(f.id)}::text, NULL::boolean`,
        )
        break
    }
  }
  // jsonb_build_object takes at most 100 arguments: chunk and concatenate
  const parts: SQL[] = []
  for (let i = 0; i < pairs.length; i += 40) parts.push(sql`jsonb_build_object(${sql.join(pairs.slice(i, i + 40), sql`, `)})`)
  return sql`(${sql.join(parts, sql` || `)})`
}
