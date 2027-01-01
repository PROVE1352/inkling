// Who may see a page is said in one place (docs/adr/3010-*, sight.ts). This reads the source of the server and
// fails when
//   - a file spells the condition itself (`scope = 'shared'`), or
//   - a statement reads pages, their text or their history and passes no door, unless the file is listed
//     below with the number of such statements and the reason.
// Run: cd apps/server && npx tsx --test src/sight.test.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import ts from 'typescript'

const SRC = path.resolve(import.meta.dirname)
const files = readdirSync(SRC, { recursive: true })
  .map((f) => String(f).replaceAll('\\', '/'))
  .filter((f) => f.endsWith('.ts') && !f.includes('.test.') && !/testHarness|TestKit|sweepKit|^db\/schema/.test(f))
  .sort()

/** Doors, and what stands on one. */
const DOORS = ['visibleTo', 'mayOpen', 'findVisiblePage', 'visibleOne', 'seesPageCond', 'seesOneCond', 'seesPageSql', 'seesLogSql', 'openToAllSql', 'openToAllCond', 'openOrOwnCond', 'openToAll', 'targetVisibleSql', 'feedRowScopeSql', 'readableLines', 'loadSharedSubtree']
const READS = /\b(?:FROM|JOIN)\s+"?(?:pages|page_texts|page_docs|page_chunks|page_changes|page_links|page_tags|page_tasks|page_snapshots|row_changes)"?\b/i
const BUILDER = /\.(?:from|innerJoin|leftJoin|rightJoin)\(\s*(?:pages|pageTexts|pageDocs|pageChunks|pageChanges|pageLinks|pageTags|pageTasks|pageSnapshots)\b/

/** Statements of `file` that read pages and name no door, by line. */
export function doorless(file: string): { line: number; text: string }[] {
  const text = readFileSync(path.join(SRC, file), 'utf8')
  if (!READS.test(text) && !BUILDER.test(text)) return []
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  // names in this file that carry a door: variables and functions whose own text names one
  const names = new Set(DOORS)
  const has = (s: string) => [...names].some((n) => new RegExp(`(?<![\\w.])${n}\\b`).test(s))
  const defs: [string, string][] = []
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) defs.push([n.name.text, n.initializer.getText()])
    // a function carries a door only when it is short enough to be a condition
    if (ts.isFunctionDeclaration(n) && n.name && n.getText().length < 1_500) defs.push([n.name.text, n.getText()])
    ts.forEachChild(n, collect)
  }
  collect(src)
  for (let again = true; again; ) {
    again = false
    for (const [name, body] of defs) {
      if (names.has(name) || body.length > 1_500 || /\bawait\b/.test(body) || !has(body)) continue // a condition, not a page somebody read
      if (READS.test(body) || BUILDER.test(body)) continue // a statement, not a condition
      names.add(name)
      again = true
    }
  }
  const out: { line: number; text: string }[] = []
  const see = (n: ts.Node): void => {
    const isSql = ts.isTaggedTemplateExpression(n) && n.tag.getText().startsWith('sql')
    // the whole chain db.select().from().where(): the outermost call
    const isChain = ts.isCallExpression(n) && BUILDER.test(n.getText()) && !(ts.isPropertyAccessExpression(n.parent) && ts.isCallExpression(n.parent.parent)) && n.expression.getText().length > 0 && BUILDER.test(n.expression.getText() + '(')
    if (isSql || isChain) {
      const t = n.getText()
      if ((isSql ? READS : BUILDER).test(t)) {
        if (!has(t)) out.push({ line: src.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: t })
        return
      }
      if (isSql) return
    }
    ts.forEachChild(n, see)
  }
  see(src)
  return out
}

/** Why these files may read pages without a door. The number is how many such statements there are. */
const AFTER = 'about one page the caller was let to (findVisiblePage or an edit check comes first), or a place under it'
const TREE = 'walks the tree, or asks about places, locks, sizes and versions: ids and numbers for a decision, shown to nobody'
const JOB = 'keeps an index, a counter or a schedule up to date; what it finds is told only through a door'
const AMONG = 'only for ids that were read through a door just before, or thrown away unless they are among them'
const HANDED = 'the condition is handed in by the caller (rowFilter): visibleTo, or openToAll for the web'
const PUBLIC = 'under a public link, whose pages come from openToAll'
const LISTED: Record<string, [number, string]> = {
  'account/deletion.ts': [6, TREE],
  'aclVersion.ts': [7, TREE],
  'agentDefaultParent.ts': [1, TREE],
  'agentInk.ts': [1, 'how many strokes the pages have that were just read'],
  'agentInstructions.ts': [4, AMONG],
  'agentRuns.ts': [3, AMONG],
  'agentTaint.ts': [2, AMONG],
  'agentTokens.ts': [1, TREE],
  'aiAccess.ts': [4, TREE],
  'aiRules.ts': [4, TREE],
  'aiScope.ts': [1, TREE],
  'aiSections.ts': [7, TREE],
  'automations/queue.ts': [3, JOB],
  'automations/runner.ts': [2, JOB],
  'basis.ts': [13, AMONG],
  'catchUp.ts': [1, AMONG],
  'charts/publicCharts.ts': [2, PUBLIC],
  'collab.ts': [4, JOB],
  'collectionQuery/rowFields.ts': [4, TREE],
  'graphMentions.ts': [1, AMONG],
  'context/changeFeed.ts': [3, AMONG],
  'context/changeLog.ts': [6, JOB],
  'context/chunkIndex.ts': [9, JOB],
  'context/contextCache.ts': [1, TREE],
  'context/outlineFirst.ts': [1, AFTER],
  'context/renamedKnown.ts': [1, AFTER],
  'context/retrieve.ts': [1, AMONG],
  'context/sectionMoves.ts': [3, AFTER],
  'context/sectionSource.ts': [6, AFTER],
  'context/sectionWrite.ts': [1, AFTER],
  'context/semantic.ts': [1, AMONG],
  'context/semanticFind.ts': [1, AMONG],
  'context/semanticIndexer.ts': [3, JOB],
  'docGen.ts': [1, AFTER],
  'docIndexer.ts': [1, JOB],
  'editLock.ts': [5, TREE],
  'fieldConvert.ts': [3, AMONG],
  'fileUses.ts': [11, JOB],
  'housekeeping.ts': [2, JOB],
  'linkIslands.ts': [1, AMONG],
  'liveAccess.ts': [5, TREE],
  'liveRows.ts': [2, 'finds claims and questions on the rows of open databases, to decide per person who is told that the database changed (docs/adr/3183-*); nothing of a row is told'],
  'liveChanges.ts': [4, 'finds the workspaces guests have a page in, and which pages changed, to decide per person who is told that the list did (docs/adr/3126-*); nothing of a page is told'],
  'liveConnections.ts': [6, TREE],
  'mcp.ts': [3, AFTER],
  'mcpTools/changedSince.ts': [1, AFTER],
  'mcpTools/commentMentions.ts': [1, AFTER],
  'mcpTools/commentTools.ts': [2, AFTER],
  'mcpTools/contextTools.ts': [1, AMONG],
  'mcpTools/sectionDates.ts': [1, AMONG],
  'md/exporter.ts': [6, HANDED],
  'md/fileExport.ts': [1, AFTER],
  'md/importer.ts': [1, TREE],
  'md/linkIndex.ts': [2, JOB],
  'md/reminders.ts': [2, JOB],
  'md/stateMarkdown.ts': [1, AFTER],
  'md/tagIndex.ts': [1, JOB],
  'md/taskIndex.ts': [3, JOB],
  'md/textIndex.ts': [1, JOB],
  'memberStatus.ts': [1, AFTER],
  'mentionIndex.ts': [4, JOB],
  'notesCheck.ts': [2, AMONG],
  'notify/engine.ts': [1, JOB],
  'notify/producers.ts': [1, JOB],
  'onboarding/state.ts': [2, 'whether they made or were given a page at all: yes or no'],
  'pageGrants.ts': [7, TREE],
  'pageDto.ts': [1, 'the size of one page, after findVisiblePage; no size is told'],
  'pageLimits.ts': [9, TREE],
  'pageReads.ts': [1, JOB],
  'pageTree.ts': [9, TREE],
  'query/compile.ts': [2, AMONG],
  'quota/room.ts': [3, TREE],
  'quota/storage.ts': [5, TREE],
  'quota/usage.ts': [2, 'totals: of the pages the person sees (visibleUsage), or of the workspace for people who may see all of it'],
  'revert.ts': [3, AFTER],
  'review.ts': [3, JOB],
  'rowHistory/read.ts': [1, AMONG],
  'rowHistory/record.ts': [3, JOB],
  'rowHistory/store.ts': [1, JOB],
  'rowHistory/undo.ts': [4, AMONG],
  'routes/activity.ts': [3, AFTER],
  'routes/agentSearch.ts': [1, AMONG],
  'routes/automations.ts': [1, AFTER],
  'routes/clip.ts': [1, TREE],
  'routes/collectionQuery.ts': [2, AFTER],
  'routes/collections.ts': [3, AFTER],
  'routes/collectionsExt.ts': [4, AFTER],
  'routes/comments.ts': [1, AFTER],
  'routes/context.ts': [1, AMONG],
  'routes/editLock.ts': [1, AFTER],
  'routes/forms.ts': [1, PUBLIC],
  'routes/largePages.ts': [1, AFTER],
  'routes/notificationSettings.ts': [2, AFTER],
  'routes/notifications.ts': [4, AMONG],
  'routes/notion.ts': [1, AFTER],
  'routes/offlineSync.ts': [3, AFTER],
  'routes/pageAccess.ts': [3, AFTER],
  'routes/pages.ts': [21, AFTER],
  'routes/public.ts': [2, PUBLIC],
  'routes/publicBlocks.ts': [1, PUBLIC],
  'routes/rowTemplates.ts': [2, AFTER],
  'routes/shareMeta.ts': [1, PUBLIC],
  'routes/sheetSync.ts': [1, TREE],
  'routes/sidebarOrder.ts': [1, AFTER],
  'routes/snapshots.ts': [3, AFTER],
  'routes/splitPage.ts': [6, AFTER],
  'routes/sync.ts': [8, AMONG],
  'routes/tasks.ts': [2, AFTER],
  'routes/verification.ts': [1, AFTER],
  'routes/workspaceAdmin.ts': [2, AFTER],
  'routes/workspaces.ts': [3, AMONG],
  'rowKeys.ts': [1, AMONG],
  'rowTemplates.ts': [1, TREE],
  'settings/store.ts': [2, TREE],
  'settings/usage.ts': [3, TREE],
  'sight.ts': [1, 'a door: whether the page of a line in the change log is still there'],
  'slack/notify.ts': [1, AMONG],
  'snapshotStore.ts': [10, AFTER],
  'staleIndex.ts': [2, JOB],
  'status/probes.ts': [1, TREE],
  'suggestions.ts': [2, AMONG],
  'agentRules.ts': [3, 'of a goal or a page for which the rule passed a door in the same statement (ruleSeen), or before: what the goal says as a hash, the ids above a page'],
  'claimLines.ts': [1, 'writes a line about a claim on a row that was just made or ended; what reads the lines passes a door'],
  'taskEnds.ts': [6, 'of a task the caller was let to, finds who has to do with it; each of them is told only of rows they see themselves (mayHear), and the caller not whom it reached'],
  'teamAgents.ts': [4, AMONG],
  'templates/structure.ts': [2, AMONG],
  'threadAnchors.ts': [2, JOB],
  'tokenRange.ts': [3, 'the range itself; and which of the pages above one that was read stand in it'],
  'unseen.ts': [1, AMONG],
  'verification.ts': [2, AMONG],
  'versions.ts': [1, TREE],
  'votes.ts': [2, TREE],
  'webhookTargetSettings.ts': [1, AMONG],
  'webhookTargets.ts': [1, TREE],
  'webhookUpdates.ts': [1, JOB],
  'webhooks.ts': [1, JOB],
  'workspaceDeletion.ts': [1, TREE],
  'workspaceListNotice.ts': [1, TREE],
}

if (process.env.SIGHT_LIST) {
  for (const f of files) for (const d of doorless(f)) console.log(`${f}:${d.line}\t${d.text.replace(/\s+/g, ' ').slice(0, 260)}`)
}

describe('one place says who may see a page', () => {
  it('no other file spells the condition', () => {
    const own = new Set(['sight.ts'])
    // the Private section as such: whose it is, not who may see it
    const section = new Set(['account/deletion.ts', 'aiSections.ts', 'pageGrants.ts', 'pageDto.ts', 'fileUses.ts', 'pageLimits.ts', 'routes/workspaces.ts', 'routes/templates.ts'])
    const bad: string[] = []
    for (const f of files) {
      if (own.has(f)) continue
      const text = readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
      for (const line of text.split('\n')) {
        const spelled = /\bscope"?\s*(=|<>)\s*'(shared|private|limited)'|(pages|p)\.scope,\s*'(shared|private|limited)'|\b(page|p|row|target|collection|c)\.scope\s*[!=]==?\s*'(shared|limited)'/.test(line)
        if (spelled && !section.has(f)) bad.push(`${f}: ${line.trim().slice(0, 160)}`)
      }
    }
    assert.deepEqual(bad, [], 'ask sight.ts instead')
  })

  it('every statement that reads pages passes a door, or its file says why not', () => {
    const wrong: string[] = []
    const seen = new Set<string>()
    for (const f of files) {
      const found = doorless(f)
      if (!found.length) continue
      seen.add(f)
      const [n] = LISTED[f] ?? [0]
      if (found.length !== n) wrong.push(`${f}: ${found.length} statements without a door, ${n} known\n${found.map((d) => `    line ${d.line}: ${d.text.replace(/\s+/g, ' ').slice(0, 140)}`).join('\n')}`)
    }
    for (const f of Object.keys(LISTED)) if (!seen.has(f)) wrong.push(`${f} reads no page without a door any more: take it off the list`)
    assert.deepEqual(wrong, [], 'use visibleTo, seesPageSql, seesLogSql or openToAllSql (sight.ts); when the page was checked before, count it in LISTED')
  })
})
