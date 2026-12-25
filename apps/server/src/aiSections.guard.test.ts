import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

// Which section a page stands in follows from the order of its list (docs/adr/2768-*). Code that writes the order has to
// place the pages again (aiSections.ts) under the tree lock. A file that starts to write it fails here until someone
// has looked at it and added it, with what places the pages.
const PLACES: Record<string, string> = {
  'aiAccess.ts': 'settleCreated moves a new page, then calls placed',
  'routes/pages.ts': 'PATCH, trash and restore call placed / settleList; create, copy and canvas call settleCreated',
  'routes/sidebarOrder.ts': 'pin, sort mode and dividers call placed / settleList',
  'routes/collections.ts': 'the order of views, not of pages',
  'pageTree.ts': 'purge promotes children to the top level: the trigger places them, a guess in a list sorted by title',
}
/** Writes other than INSERT (a new page is placed by the trigger). */
const COLS = 'parent_id|sort_order|pinned|child_sort|divider_before'
const WRITES = [
  new RegExp(`UPDATE pages\\b[^\`;]*?\\bSET\\b((?!\\b(WHERE|FROM)\\b)[^\`;])*?\\b(${COLS})\\s*=`),
  /UPDATE (workspaces|workspace_members)\b[^`;]*?\bSET\b[^`;]*?\b(root_child_sort|private_child_sort)\s*=/,
  /\.update\(pages\)\s*\.set\(\{[^)]*?\b(parentId|sortOrder|pinned|childSort|dividerBefore)\b\s*[:,}]/,
  /\bupdates\.(parentId|sortOrder)\s*=/,
  /\b(rootChildSort|privateChildSort): body/,
]

describe('code that changes the order of the sidebar', () => {
  const root = path.dirname(fileURLToPath(import.meta.url))
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.startsWith('db/'))
  const found = files.filter((f) => {
    const text = readFileSync(path.join(root, f), 'utf8')
    return WRITES.some((re) => re.test(text))
  })

  it('is known, and says how the pages are placed', () => {
    assert.deepEqual(found.sort(), Object.keys(PLACES).sort())
  })

  it('takes the tree lock before it reads the order', () => {
    for (const f of ['routes/pages.ts', 'routes/sidebarOrder.ts']) assert.match(readFileSync(path.join(root, f), 'utf8'), /lockTree\(tx, visible\.workspaceId\)/, f)
    assert.match(readFileSync(path.join(root, 'aiSections.ts'), 'utf8'), /async function settle\([^]*?\{\n {2}await lockTree\(/)
  })
})
