// Ids that come in are lower case from the first line on (docs/adr/3150-*): what the server keeps in memory (open documents, their
// connections, caches) is told apart by the id as text, while PostgreSQL finds a page by an id in either case.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { idParam } from './helpers'

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]))

it('every id in a request is read in lower case', () => {
  assert.equal(idParam({ id: 'AE50529B-788F-4833-A324-B2C4AB745A5F' }), 'ae50529b-788f-4833-a324-b2c4ab745a5f')
  const bare: string[] = []
  for (const f of [...files('src'), ...files('../../packages/shared/src')]) {
    if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/\.params as \{ id: string/.test(line)) bare.push(`${f}:${i + 1} (idParam)`)
      // collab.ts refuses other names instead: a document has one
      if (/\.uuid\(|\bz\.guid\(/.test(line) && !/\.uuid\([^()]*\)\.(toLowerCase\(\)|regex\(\/\^\[0-9a-f-\]\+\$\/\))/.test(line)) bare.push(`${f}:${i + 1}`)
    })
  }
  assert.deepEqual(bare, [], 'write z.uuid().toLowerCase()')
})
