// Every place that inserts pages, files, members or workspaces is in the table of ADR 2505 and runs a
// limit check (docs/adr/2505-*). A new insert site fails this test until it is added to the table
// below with how it is checked.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DISABLED_FEATURE_NAMES } from '@inkling/shared'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function sources(dir = SRC, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts') && !/TestKit|testHarness|Fixture|fixture/.test(p)) out.push(p)
  }
  return out
}

/** `file:table` → how many inserts there are and how the site is checked. */
const SITES: Record<string, { n: number; check: 'room' | 'user' | 'exempt'; why: string }> = {
  // pages
  'routes/pages.ts:pages': { n: 3, check: 'room', why: 'create, duplicate (whole subtree), expand to canvas' },
  'rowTemplates.ts:pages': { n: 1, check: 'room', why: 'createRows: one row or several (all or none): REST rows, MCP create_rows, public form answers' },
  'routes/collectionsExt.ts:pages': { n: 1, check: 'room', why: 'row batch, all rows or none' },
  'md/importer.ts:pages': { n: 2, check: 'room', why: 'single .md, folder/zip (all pages or none)' },
  'md/notionImport.ts:pages': { n: 1, check: 'room', why: 'all pages or none, archive bytes reserved' },
  'templates/structure.ts:pages': { n: 1, check: 'room', why: 'instantiateTree: templates, onboarding sample, MCP create_from_template' },
  'routes/clip.ts:pages': { n: 1, check: 'room', why: 'web clipper' },
  'routes/splitPage.ts:pages': { n: 1, check: 'room', why: 'insertChildren: split, rotation' },
  'routes/sync.ts:pages': { n: 1, check: 'room', why: 'vault sync (experimental)' },
  'routes/sheetSync.ts:pages': { n: 1, check: 'room', why: 'sheets sync (experimental), all new rows or none' },
  'routes/tasks.ts:pages': { n: 1, check: 'room', why: 'the workspace to-do document' },
  // files: a row is made by storedFiles.ts alone (docs/adr/3190-*); who calls it counts as the insert site
  'storedFiles.ts:files': { n: 3, check: 'exempt', why: 'keepFile (the row, and the question whether it is there) and storeFile, which calls it' },
  'routes/files.ts:files': { n: 1, check: 'room', why: 'upload in a transaction, bytes reserved' },
  'md/importer.ts:files': { n: 1, check: 'room', why: 'checked before the first write and in the page transaction; removed if it fails' },
  'md/notionImport.ts:files': { n: 1, check: 'room', why: 'archive bytes reserved in the page transaction' },
  // members and workspaces
  'routes/workspaces.ts:workspaceMembers': { n: 3, check: 'room', why: 'create (owner), join, direct add' },
  'routes/workspaces.ts:workspaces': { n: 1, check: 'user', why: 'create' },
  'routes/auth.ts:workspaceMembers': { n: 1, check: 'exempt', why: 'the sign-up workspace: one is always allowed' },
  'routes/auth.ts:workspaces': { n: 1, check: 'exempt', why: 'the sign-up workspace' },
  'routes/oidc.ts:workspaceMembers': { n: 1, check: 'exempt', why: 'a new OIDC account: its first workspace' },
  'routes/oidc.ts:workspaces': { n: 1, check: 'exempt', why: 'a new OIDC account: its first workspace' },
  // trial accounts (docs/adr/2555-*): bounded by TRIAL_MAX_ACCOUNTS × one workspace each and not counted in
  // LIMIT_WORKSPACES_TOTAL; a trial account cannot make another (POST /workspaces is in
  // TRIAL_RESTRICTED_ROUTES), both fixed in account/trial*.test.ts
  'account/trial.ts:workspaceMembers': { n: 1, check: 'exempt', why: 'the trial account\'s only workspace: TRIAL_MAX_ACCOUNTS × 1, outside LIMIT_WORKSPACES_TOTAL, no second one (trial gate)' },
  'account/trial.ts:workspaces': { n: 1, check: 'exempt', why: 'the trial account\'s only workspace: TRIAL_MAX_ACCOUNTS × 1, outside LIMIT_WORKSPACES_TOTAL, no second one (trial gate)' },
}

/** Inserts into `table`; for files also the calls that make a row. */
const insertInto = (table: string, flags = '') =>
  new RegExp(String.raw`\.insert\(\s*(?:schema\.)?${table}\s*\)${table === 'files' ? String.raw`|(?<!function )\b(?:keepFile|storeFile)\(` : ''}`, flags)

describe('limits on every creating path (docs/adr/2505-*)', () => {
  it('every insert into pages, files, workspace_members and workspaces is listed and checked', () => {
    const found = new Map<string, number>()
    for (const file of sources()) {
      const src = readFileSync(file, 'utf8')
      const rel = path.relative(SRC, file).split(path.sep).join('/')
      for (const table of ['pages', 'files', 'workspaceMembers', 'workspaces']) {
        const n = (src.match(insertInto(table, 'g')) ?? []).length
        if (n) found.set(`${rel}:${table}`, n)
      }
      assert.doesNotMatch(src, /INSERT\s+INTO\s+(?:"?pages"?|"?files"?|workspace_members|"?workspaces"?)\s*\(/i, `${rel}: raw SQL insert`)
    }
    for (const [key, n] of found) {
      const site = SITES[key]
      assert.ok(site, `${key}: a new insert site; add a limit check and list it in quota/sweep.test.ts and ADR 2505`)
      assert.equal(n, site.n, `${key}: ${n} inserts, ${site.n} listed`)
    }
    for (const key of Object.keys(SITES)) assert.ok(found.has(key), `${key}: listed but no longer found`)
  })

  it('every listed site that inserts pages or files calls assertWorkspaceRoom before each insert', () => {
    for (const [key, site] of Object.entries(SITES)) {
      if (site.check === 'exempt') continue
      const [rel, table] = key.split(':')
      const src = readFileSync(path.join(SRC, rel), 'utf8')
      const lines = src.split('\n')
      const fn = site.check === 'user' ? 'assertUserRoom' : 'assertWorkspaceRoom'
      lines.forEach((line, i) => {
        if (!insertInto(table).test(line)) return
        // the check sits in the same function, at most 60 lines above (the batch sites check once before the loop); with
        // keepFile it is in the function that runs in the row's transaction, right below
        const above = line.includes('keepFile(') ? lines.slice(i, i + 4).join('\n') : lines.slice(Math.max(0, i - 60), i + 1).join('\n')
        const ok = above.includes(fn) || (table === 'workspaceMembers' && /assertUserRoom|assertWorkspaceRoom/.test(above))
        assert.ok(ok, `${rel}:${i + 1} inserts into ${table} without ${fn} above it`)
      })
    }
  })

  it('the feature table names only known features', async () => {
    const { FEATURE_ROUTES } = await import('./features')
    assert.deepEqual(Object.keys(FEATURE_ROUTES).sort(), [...DISABLED_FEATURE_NAMES].sort())
    for (const routes of Object.values(FEATURE_ROUTES)) {
      for (const r of routes) assert.match(r, /^(GET|POST|PUT|PATCH|DELETE) \/api\//)
    }
  })
})
