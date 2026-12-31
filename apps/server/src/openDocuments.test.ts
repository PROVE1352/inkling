// Hocuspocus lists a document before it has read the page into it, and until then it is empty. So the list is
// asked in few places, and everyone who wants the text of an open page asks liveDoc() (docs/adr/3061-*).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = path.dirname(fileURLToPath(import.meta.url))
const LIST = /\b(?:hocuspocus|instance|h)\s*[?!]?\s*\.\s*documents\b|\bdocuments\s*\??\.\s*get\s*\(|\{[^{}]*\bdocuments\b[^{}]*\}\s*=\s*(?:hocuspocus|instance)\b/g

/** Uses of the list, and why each is no read of a page's text. For a new one: liveDoc(), or say here why not. */
const ALLOWED: Record<string, { uses: number; why: string }> = {
  'liveConnections.ts': { uses: 12, why: 'liveDoc() itself; connections (people, access, whose inbox is open); names of open pages' },
  'collab.ts': { uses: 12, why: 'store, unload and retry of a document they already have; loadedDocs is checked before text is used; messages; how far it is stored' },
  'collabUnload.ts': { uses: 5, why: 'which document of a page stays in memory' },
  'routes/splitPage.ts': { uses: 1, why: 'who has the page open' },
}

it('the text of an open page is asked for with liveDoc(), not from the list of documents', () => {
  const found: Record<string, number> = {}
  for (const f of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
    if (!f.endsWith('.ts') || /(\.test|TestKit|testHarness)\.ts$/.test(f)) continue
    const code = readFileSync(path.join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
    const n = code.match(LIST)?.length ?? 0
    if (n) found[f.split(path.sep).join('/')] = n
  }
  assert.deepEqual(found, Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, a.uses])))
})
