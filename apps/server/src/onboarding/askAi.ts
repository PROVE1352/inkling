import { sql } from 'drizzle-orm'
import { db } from '../db/index'
import { claimState, onboardingEnabled } from './state'

/**
 * Whether a person who just joined `workspaceId` with an invite link is asked which AI they use (docs/adr/3270-*), and the record
 * that they were: one statement, so of two joins at once only one asks, and nobody is asked twice.
 *
 * Not asked: with ONBOARDING=off (the screen could not tell when the AI connects either), a trial account, somebody whose AI has
 * connected or signed in before, and somebody whose AIs are all blocked in this workspace. None of those is recorded: a later
 * invitation may ask.
 */
export async function askAboutAi(userId: string, workspaceId: string): Promise<boolean> {
  if (!onboardingEnabled()) return false
  await claimState(userId)
  const at = new Date().toISOString()
  const rows = (await db.execute(sql`
    UPDATE user_onboarding o
       SET state = o.state || jsonb_build_object('aiAskedAt', ${at}::text), updated_at = now()
     WHERE o.user_id = ${userId} AND o.state->'aiAskedAt' IS NULL AND o.state->'agentAt' IS NULL
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = o.user_id AND u.trial)
       AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.user_id = o.user_id AND (g.kind = 'oauth' OR g.last_used_at IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM workspace_agent_blocks b WHERE b.workspace_id = ${workspaceId} AND b.user_id = o.user_id AND b.client_id IS NULL)
    RETURNING o.user_id
  `)) as unknown as unknown[]
  return rows.length > 0
}
