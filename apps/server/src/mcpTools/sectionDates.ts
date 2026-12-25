import { sql } from 'drizzle-orm'
import { db } from '../db/index'
import { keyOf } from './editDates'
import type { SectionDates } from './editDates'

/** When each section was last changed (./editDates.ts). Page ids must come from a permission-checked read. */
export async function sectionDatesFor(sections: { pageId: string; anchor: string }[]): Promise<SectionDates> {
  const out: SectionDates = new Map()
  const uniq = new Map(sections.map((s) => [keyOf(s.pageId, s.anchor), s]))
  if (!uniq.size) return out
  const list = JSON.stringify([...uniq.values()].map((s) => ({ p: s.pageId, a: s.anchor })))
  // a section that only moved kept its text
  const rows = (await db.execute(sql`
    SELECT x.p::text AS "pageId", x.a AS anchor, sec.changed_at AS at, page.logged, page.added
      FROM jsonb_to_recordset(${list}::jsonb) AS x(p uuid, a text)
      LEFT JOIN LATERAL (
        SELECT c.changed_at FROM page_changes c
         WHERE c.page_id = x.p AND c.anchor = x.a AND c.kind IN ('added', 'modified', 'renamed')
         ORDER BY c.seq DESC LIMIT 1
      ) sec ON true
      -- only for sections without a row; page-level rows have no anchor, so both probes are short
      LEFT JOIN LATERAL (
        SELECT EXISTS (SELECT 1 FROM page_changes c WHERE c.page_id = x.p) AS logged,
               (SELECT c.changed_at FROM page_changes c WHERE c.page_id = x.p AND c.anchor IS NULL AND c.kind = 'page_added' LIMIT 1) AS added
         WHERE sec.changed_at IS NULL
      ) page ON true
  `)) as unknown as { pageId: string; anchor: string; at: string | Date | null; logged: boolean | null; added: string | Date | null }[]
  for (const r of rows) {
    const at = r.at ?? r.added
    if (at) out.set(keyOf(r.pageId, r.anchor), new Date(at))
    else if (r.logged) out.set(keyOf(r.pageId, r.anchor), 'earlier')
  }
  return out
}
