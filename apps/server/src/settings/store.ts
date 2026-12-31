import { and, desc, eq, lt, sql } from 'drizzle-orm'
import type { SettingChangeInput, SettingChangesDTO, SettingEffectDTO } from '@inkling/shared'
import { agentUploadEnv, parseAgentUploadEnv } from '../agentUploads'
import { db, relaxStatementTimeout } from '../db/index'
import { serverSettingChanges, serverSettings, users } from '../db/schema'
import { useSemanticEnv } from '../context/semanticConfig'
import { env, readScreenEnv, readUpdateEnv, updateEnv, useServiceEnv } from '../env'
import { AppError, badRequest, notFound } from '../errors'
import { limits, parseLimitsEnv, replaceLimits, type Limits } from '../limits'
import type { Tx } from '../pageTree'
import { instanceLimitChanged } from '../quota/instance'
import { workspaceLimitChanged } from '../quota/storage'
import { snapshotBudget } from '../quota/versions'
import { openSecret, sealSecret, secretBoxAvailable } from '../secretBox'
import { brokenSettings, brokenValue, effectiveEnv, lockedBy, readSetting, settingOf, stored, type ScreenSetting, type StoredSetting } from './registry'
import { assertServices } from './services'

/**
 * Settings made on the admin screen (docs/adr/3210-*, 3211-*): read once at boot, kept in memory, and put into the objects
 * the code reads (`limits`, `env`, `agentUploadEnv`, `updateEnv`) then and after every save. One process owns a database
 * (instanceLock.ts), so nothing else can change them meanwhile.
 */

/** Puts what is stored into use. Nothing awaits: a request sees all of a save or nothing of it. */
function apply(): void {
  const e = effectiveEnv()
  // both parsers first: neither can refuse what readSetting lets through, but a throw must not leave half of it
  const nextLimits = parseLimitsEnv(e)
  const nextUploads = parseAgentUploadEnv(e)
  replaceLimits(nextLimits)
  Object.assign(agentUploadEnv, nextUploads)
  Object.assign(env, readScreenEnv(e))
  Object.assign(updateEnv, readUpdateEnv(e))
  useServiceEnv(e)
  useSemanticEnv(e as NodeJS.ProcessEnv)
}

type Row = { name: string; value: string | null; sealed: string | null; rev: number }

/** Purpose label of secretBox.ts; the name of the setting is bound to the ciphertext. */
const SEAL = 'server-setting'

function asStored(s: ScreenSetting, row: Row): StoredSetting {
  if (s.kind === 'secret') {
    if (row.sealed === null) return { value: null, rev: row.rev, broken: false }
    try {
      return { value: openSecret(SEAL, row.sealed, s.name).toString('utf8'), rev: row.rev, broken: false }
    } catch {
      // APP_SECRET_KEY is gone or another one: the secret counts as absent until it is typed again
      return { value: null, rev: row.rev, broken: true }
    }
  }
  if (row.value === null) return { value: null, rev: row.rev, broken: false }
  const ok = readSetting(s, row.value)
  return ok !== null ? { value: ok, rev: row.rev, broken: false } : { value: brokenValue(s, row.value), rev: row.rev, broken: true }
}

const COLUMNS = { name: serverSettings.name, value: serverSettings.value, sealed: serverSettings.sealed, rev: serverSettings.rev }

function fill(rows: Row[]): void {
  stored.clear()
  for (const row of rows) {
    const s = settingOf(row.name) // unknown: a newer version's, left alone
    if (s) stored.set(s.name, asStored(s, row))
  }
}

/** At boot, after the migrations. A value that cannot be read is replaced (docs/adr/3212-*), never a reason not to start. */
export async function loadServerSettings(log: (msg: string) => void = () => {}): Promise<void> {
  fill(await db.select(COLUMNS).from(serverSettings))
  apply()
  const used = [...stored].filter(([name, s]) => (s.value !== null || s.broken) && !lockedBy(name)).map(([name]) => name)
  if (used.length) log(`[inkling] settings from the admin screen: ${used.sort().join(', ')}`)
  const broken = brokenSettings()
  if (broken.length) log(`[inkling] stored settings that cannot be read, a safe value is used (Server admin › Server status): ${broken.join(', ')}`)
}

/** For the server status: absent while nothing was ever set on the screen. */
export function settingsFact(): { stored: number; broken: string[] } | undefined {
  const n = [...stored].filter(([name, s]) => (s.value !== null || s.broken) && !lockedBy(name)).length
  return n ? { stored: n, broken: brokenSettings() } : undefined
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

/** pg advisory lock: also a second process (SINGLE_INSTANCE=0) saves after the first. */
const SETTINGS_LOCK = 4_651_210

let turn: Promise<unknown> = Promise.resolve()
/** Saves go one after the other, commit and memory together, so an earlier one is never put into use last. */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const job = turn.catch(() => {}).then(run)
  turn = job.catch(() => {})
  return job
}

/** Changes what is stored in memory and puts it into use while the server runs. */
function putIntoUse(change: () => void): void {
  const was = { instance: limits.instanceStorageMb, workspace: limits.workspaceStorageMb }
  change()
  apply()
  // What was measured or marked under the old limit is looked at again, after the answer.
  if (limits.instanceStorageMb !== was.instance) void instanceLimitChanged().catch((err: unknown) => console.warn('[inkling] measuring the storage after a new limit failed', err))
  if (limits.workspaceStorageMb !== was.workspace) void workspaceLimitChanged().catch((err: unknown) => console.warn('[inkling] counting the workspaces after a new limit failed', err))
}

/**
 * The database is right when the two differ: another process saved (SINGLE_INSTANCE=0), or a commit whose answer was lost.
 * Without this every later save would name a `rev` the database no longer has, until the next start.
 */
function catchUp(rows: Row[]): void {
  const known = rows.filter((r) => settingOf(r.name))
  if (known.length === stored.size && known.every((r) => stored.get(r.name)?.rev === r.rev)) return
  putIntoUse(() => fill(rows))
  console.warn('[inkling] the settings in the database were not the ones in use: read again')
}

export interface CheckedChange {
  setting: ScreenSetting
  value: string | null
  rev: number
}

/** The changes of a request, each one a setting the screen may set now, with a value it can have. */
export function checkChanges(changes: SettingChangeInput[]): CheckedChange[] {
  const seen = new Set<string>()
  return changes.map((c) => {
    const s = settingOf(c.name)
    if (!s || seen.has(c.name)) throw badRequest(`Not a setting of the admin screen, or named twice: ${c.name}`)
    seen.add(c.name)
    const file = lockedBy(s.name)
    if (file) throw new AppError(409, 'SETTING_LOCKED', `${s.name} is decided by ${file} in the settings file`, undefined, { name: s.name })
    const value = c.value === null || !c.value.trim() ? null : readSetting(s, c.value)
    if (value !== null && s.kind === 'secret' && !secretBoxAvailable()) throw new AppError(409, 'SETTING_NEEDS_KEY', 'Set APP_SECRET_KEY in the settings file first: a secret is only stored encrypted')
    if (c.value?.trim() && value === null) throw new AppError(400, 'SETTING_INVALID', `${s.name} cannot have this value`, undefined, { name: s.name })
    // the default is not stored: a later version may change it
    return { setting: s, value: value === s.default ? null : value, rev: c.rev }
  })
}

/** The limits after `changes`, as the server would read them. */
function limitsAfter(changes: CheckedChange[]): Limits {
  const next = new Map(stored)
  for (const c of changes) next.set(c.setting.name, { value: c.value, rev: 0, broken: false })
  return parseLimitsEnv(effectiveEnv(process.env, next))
}

/**
 * What the next hourly cleanup deletes for good only because of these changes (housekeeping.ts purgeOldTrash and
 * purgeExpiredWorkspaces, an hour from now). Pages under a page that goes are counted too. Versions go later, each when
 * its page is saved again.
 */
export async function countEffect(exec: Pick<Tx, 'execute'>, changes: CheckedChange[]): Promise<SettingEffectDTO> {
  const next = limitsAfter(changes)
  const out: SettingEffectDTO = { trashPages: 0, workspaces: 0, versions: await versionsLost(exec, next.versionsPerPage) }
  const was = limits.trashDays
  if (next.trashDays !== undefined && (was === undefined || next.trashDays < was)) {
    const kept = was === undefined ? sql`w.trash_retention_days` : sql`LEAST(w.trash_retention_days, ${was}::int)`
    const [r] = (await exec.execute(sql`
      WITH RECURSIVE due AS (
        SELECT p.id FROM pages p JOIN workspaces w ON w.id = p.workspace_id
         WHERE p.deleted_at < now() + interval '1 hour' - make_interval(days => LEAST(w.trash_retention_days, ${next.trashDays}::int))
           AND p.deleted_at >= now() - make_interval(days => ${kept})
        UNION
        SELECT c.id FROM pages c JOIN due d ON c.parent_id = d.id WHERE c.deleted_at IS NOT NULL
      ) SELECT count(*)::int AS n FROM due
    `)) as unknown as { n: number }[]
    out.trashPages = Number(r?.n ?? 0)
  }
  if (next.workspaceRestoreDays < limits.workspaceRestoreDays) {
    const [r] = (await exec.execute(sql`
      SELECT count(*)::int AS n FROM workspaces
       WHERE deleted_at < now() + interval '1 hour' - make_interval(days => ${next.workspaceRestoreDays})
         AND deleted_at >= now() - make_interval(days => ${limits.workspaceRestoreDays})
    `)) as unknown as { n: number }[]
    out.workspaces = Number(r?.n ?? 0)
  }
  return out
}

/**
 * How many stored versions no longer fit under a lower LIMIT_VERSIONS_PER_PAGE and did fit under the present one: what
 * pruneSet (snapshotStore.ts) says, for all pages in one statement. Pages with few versions are passed over on the index
 * alone, and no stored document is read.
 */
async function versionsLost(exec: Pick<Tx, 'execute'>, limit: number | null): Promise<number> {
  const [is, was] = [snapshotBudget(limit), snapshotBudget()]
  if (is.total >= was.total) return 0
  const least = Math.min(is.total, is.perClient, is.perPage)
  const fits = (b: typeof is) => sql`(NOT step OR (of_client <= ${b.perClient}::int AND of_steps <= ${b.perPage}::int))`
  const [r] = (await exec.execute(sql`
    WITH many AS (
      SELECT page_id FROM page_snapshots GROUP BY page_id HAVING count(*) > ${least}::int
    ), ranked AS (
      SELECT s.page_id, s.created_at, s.id, s.step IS NOT NULL AS step,
             row_number() OVER (PARTITION BY s.page_id, s.step IS NOT NULL, COALESCE(s.via_client, '') ORDER BY s.created_at DESC, s.id DESC) AS of_client,
             row_number() OVER (PARTITION BY s.page_id, s.step IS NOT NULL ORDER BY s.created_at DESC, s.id DESC) AS of_steps
        FROM page_snapshots s JOIN many USING (page_id)
    ), placed AS (
      SELECT ${fits(is)} AS fits_is, ${fits(was)} AS fits_was,
             count(*) FILTER (WHERE ${fits(is)}) OVER page AS n_is, count(*) FILTER (WHERE ${fits(was)}) OVER page AS n_was
        FROM ranked WINDOW page AS (PARTITION BY page_id ORDER BY created_at DESC, id DESC)
    )
    SELECT count(*)::int AS n FROM placed
     WHERE fits_was AND n_was <= ${was.total}::int AND NOT (fits_is AND n_is <= ${is.total}::int)
  `)) as unknown as { n: number }[]
  return Number(r?.n ?? 0)
}

/**
 * Saves all of `changes` or none, and puts them into use. 409 SETTINGS_CHANGED when one was changed since it was shown;
 * 409 SETTINGS_WOULD_DELETE when more would be deleted than the person agreed to; and what assertServices says.
 */
export function saveSettings(changes: CheckedChange[], by: { id: string; origin: string }, opts: { agreed?: SettingEffectDTO; undo?: boolean } = {}): Promise<void> {
  return inTurn(async () => {
    const saved = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETTINGS_LOCK})`)
      const rows = await tx.select(COLUMNS).from(serverSettings)
      catchUp(rows) // before anything below asks the memory
      const row = new Map(rows.map((r) => [r.name, r]))
      const stale = changes.filter((c) => (row.get(c.setting.name)?.rev ?? 0) !== c.rev).map((c) => c.setting.name)
      if (stale.length) {
        throw new AppError(409, 'SETTINGS_CHANGED', `Changed by someone else meanwhile: ${stale.join(', ')}`, undefined, { names: stale })
      }
      assertServices(changes, by)
      await relaxStatementTimeout(tx)
      const effect = await countEffect(tx, changes)
      if (effect.trashPages > (opts.agreed?.trashPages ?? 0) || effect.workspaces > (opts.agreed?.workspaces ?? 0) || effect.versions > (opts.agreed?.versions ?? 0)) {
        throw new AppError(409, 'SETTINGS_WOULD_DELETE', 'Something would be deleted for good', undefined, { ...effect })
      }
      const done: Row[] = []
      for (const c of changes) {
        const old = row.get(c.setting.name)
        const secret = c.setting.kind === 'secret'
        if (secret ? (stored.get(c.setting.name)?.value ?? null) === c.value && !stored.get(c.setting.name)?.broken : (old?.value ?? null) === c.value) continue // said, but the same
        const kept = secret ? { value: null, sealed: c.value === null ? null : sealSecret(SEAL, Buffer.from(c.value, 'utf8'), c.setting.name) } : { value: c.value, sealed: null }
        const next = { ...kept, rev: c.rev + 1, updatedAt: new Date(), updatedBy: by.id }
        await tx.insert(serverSettings).values({ name: c.setting.name, ...next }).onConflictDoUpdate({ target: serverSettings.name, set: next })
        await tx.insert(serverSettingChanges).values({ name: c.setting.name, before: old?.value ?? null, after: kept.value, secret, by: by.id, undo: !!opts.undo })
        done.push({ name: c.setting.name, ...kept, rev: next.rev })
      }
      return done
    }).catch(async (err: unknown) => {
      // it may have been saved and only the answer lost: what counts is in the database
      if (!(err instanceof AppError)) await db.select(COLUMNS).from(serverSettings).then(catchUp).catch(() => {})
      throw err
    })
    if (!saved.length) return
    putIntoUse(() => {
      for (const r of saved) stored.set(r.name, asStored(settingOf(r.name)!, r))
    })
  })
}

// ---------------------------------------------------------------------------
// The record of changes
// ---------------------------------------------------------------------------

const PAGE = 50

/** Newest first, without the values of secrets. */
export async function listChanges(before: number | null): Promise<SettingChangesDTO> {
  const c = serverSettingChanges
  const rows = await db
    .select({ id: c.id, name: c.name, before: c.before, after: c.after, secret: c.secret, undo: c.undo, at: c.at, byId: users.id, byName: users.name })
    .from(c)
    .leftJoin(users, eq(users.id, c.by))
    .where(before === null ? undefined : lt(c.id, before))
    .orderBy(desc(c.id))
    .limit(PAGE + 1)
  return {
    changes: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      name: r.name,
      before: r.secret ? null : r.before,
      after: r.secret ? null : r.after,
      at: r.at.toISOString(),
      by: r.byId ? { id: r.byId, name: r.byName ?? '' } : null,
      undo: r.undo,
      secret: r.secret,
    })),
    next: rows.length > PAGE ? rows[PAGE - 1].id : null,
  }
}

/** The change that takes `id` back: only the newest of its setting, or what somebody decided later would be undone too. */
export async function undoOf(id: number): Promise<CheckedChange[]> {
  const c = serverSettingChanges
  const [row] = await db.select().from(c).where(and(eq(c.id, id), eq(c.secret, false))).limit(1)
  if (!row) throw notFound('CHANGE_NOT_FOUND', 'No such change')
  const [newest] = await db.select({ id: c.id }).from(c).where(eq(c.name, row.name)).orderBy(desc(c.id)).limit(1)
  const [now] = await db.select({ rev: serverSettings.rev }).from(serverSettings).where(eq(serverSettings.name, row.name)).limit(1)
  if (!now || newest?.id !== id) throw new AppError(409, 'SETTINGS_CHANGED', `Changed again since: ${row.name}`, undefined, { names: [row.name] })
  // changed between here and the save: the save sees another `rev`
  return checkChanges([{ name: row.name, value: row.before, rev: now.rev }])
}
