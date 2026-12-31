import { eq, sql } from 'drizzle-orm'
import type { ServerSetupDTO } from '@inkling/shared'
import { db } from '../db/index'
import { serverSettings } from '../db/schema'
import { onboardingOn } from './registry'

/**
 * The first steps of a new server: invite, backups, connect an AI (docs/adr/3216-*). They open by themselves until an
 * administrator closes them, and only while nobody else has an account: `setup.done` is there from the migration on
 * where people were already (0081), and is written here when they are closed.
 */
const DONE = 'setup.done'

export async function setupState(): Promise<ServerSetupDTO> {
  if (!onboardingOn()) return { open: false }
  const [done] = await db.select({ name: serverSettings.name }).from(serverSettings).where(eq(serverSettings.name, DONE)).limit(1)
  if (done) return { open: false }
  const [r] = (await db.execute(sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM users WHERE NOT trial LIMIT 2) u`)) as unknown as { n: number }[]
  return { open: r?.n === 1 }
}

export async function closeSetup(by: string): Promise<ServerSetupDTO> {
  await db.insert(serverSettings).values({ name: DONE, value: 'closed', updatedBy: by }).onConflictDoNothing()
  return { open: false }
}
