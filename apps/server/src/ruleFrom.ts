import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { hiddenTreeSql } from './aiScope'
import { pages } from './db/schema'
import { visibleTo } from './pageDto'
import { openToAllSql } from './sight'

/**
 * SQL, of suggestion `s`: not a rule learned on a goal this person may not see (docs/adr/3225-*). A page of instructions is open to everybody, but what an
 * agent proposes there after working on a limited goal may say what that goal was about. Everything that reads suggestions asks this next to the page.
 * A goal that is gone for good is seen by nobody (one everybody saw leaves its mark behind, pageTree.ts).
 */
export const ruleOpenSql = (userId: string): SQL => sql`(NOT s.from_goal OR EXISTS (SELECT 1 FROM pages WHERE ${pages.id} = s.run_id AND ${visibleTo(userId)}))`

/**
 * SQL, of suggestion `s` in this workspace: learned on a goal that not everybody and every agent may see, or that is gone. It is not taken into the text of
 * the page, which all of them read: not by a person, and not by an auto-accept rule.
 */
export const ruleKeptSql = (workspaceId: string): SQL =>
  sql`(s.from_goal AND NOT EXISTS (SELECT 1 FROM pages g WHERE g.id = s.run_id AND ${openToAllSql(sql`g`)} AND g.id NOT IN ${hiddenTreeSql(sql`(${workspaceId}::uuid)`)}))`
