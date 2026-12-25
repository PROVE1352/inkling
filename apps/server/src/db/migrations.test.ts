// The migration journal is one chain (docs/adr/2900-*). Two branches that each add a migration merge into a journal
// that parses and is wrong: an entry lost, a `when` older than the one before (drizzle applies only what is newer than
// the last applied one, so a server would skip it without a word), or two snapshots with the same parent (the next
// `db:generate` then compares with a schema that lacks one of the two).
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle')
const { entries } = JSON.parse(readFileSync(path.join(DIR, 'meta/_journal.json'), 'utf8')) as { entries: { idx: number; when: number; tag: string }[] }
const pairs = entries.slice(1).map((e, i) => [entries[i], e] as const)

describe('migration journal', () => {
  it('numbers and times go up, and the number is in the name', () => {
    for (const [a, b] of pairs) {
      assert.ok(b.idx > a.idx, `${b.tag} comes after ${a.tag} with the number ${b.idx}`)
      assert.ok(b.when > a.when, `${b.tag} has a "when" that is not later than ${a.tag}: a server that has the first would skip it`)
    }
    for (const e of entries) assert.ok(e.tag.startsWith(`${String(e.idx).padStart(4, '0')}_`), e.tag)
  })

  it('every SQL file is in the journal, and every entry has its file', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).map((f) => f.slice(0, -4)).sort()
    assert.deepEqual(entries.map((e) => e.tag).sort(), files)
  })

  it('each snapshot follows the one before: else generate the later migration again after the merge', () => {
    const snap = (idx: number) => {
      const file = path.join(DIR, 'meta', `${String(idx).padStart(4, '0')}_snapshot.json`)
      return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { id: string; prevId: string }) : null
    }
    for (const [a, b] of pairs) {
      if (b.idx <= 18) continue // 0016 and 0017 were written by hand, without snapshots
      assert.ok(snap(b.idx), `${b.tag} has no snapshot`)
      assert.equal(snap(b.idx)!.prevId, snap(a.idx)!.id, `${b.tag} does not follow ${a.tag}`)
    }
  })
})
