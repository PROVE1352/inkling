// deploy/backup/restore-test.sh asks for disk space before it copies the database (docs/adr/2793-*). The real
// script runs with a `psql` and a `df` of this test in front of the PATH: what matters is that nothing is created
// without room, that the reason reaches status.json, and which disk was asked. Linux only (flock, GNU tools).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('../../../../deploy/backup/restore-test.sh', import.meta.url))
const MB = 1024 * 1024
const tools = process.platform === 'linux' && spawnSync('bash', ['-c', 'command -v flock perl sha256sum']).status === 0

describe('restore test: disk space first', { skip: !tools }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'inkling-restoretest-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  let n = 0

  /** Runs the script against a database of `dbMb`; free space in MiB as the server and as the backup volume see it. */
  function run(o: { dbMb: number; dbFreeMb: number | null; backupFreeMb: number; status?: object }) {
    const dir = path.join(root, String(++n))
    const bin = path.join(dir, 'bin')
    const set = path.join(dir, 'backups/sets/20260101-030000')
    mkdirSync(bin, { recursive: true })
    mkdirSync(set, { recursive: true })
    const files = { 'db.dump': 'dump', 'data.tar.gz': 'tar' }
    for (const [name, body] of Object.entries(files)) writeFileSync(path.join(set, name), body)
    writeFileSync(path.join(set, 'SHA256SUMS'), Object.entries(files).map(([f, b]) => `${createHash('sha256').update(b).digest('hex')}  ${f}\n`).join(''))
    writeFileSync(path.join(set, 'manifest.json'), JSON.stringify({ files: Object.keys(files).map((name) => ({ name })), db: { rowCounts: { 'public.t': 1 } }, data: { entries: 0 } }))
    if (o.status) writeFileSync(path.join(dir, 'backups/status.json'), JSON.stringify(o.status))
    const log = path.join(dir, 'sql.log')
    writeFileSync(log, '')
    // CREATE DATABASE fails here on purpose: reaching it is what "the test was started" means
    writeFileSync(
      path.join(bin, 'psql'),
      `#!/bin/bash
args="$*"; case "$args" in *" -c "*) sql="$args" ;; *) sql=$(cat) ;; esac
printf '%s\\n' "$sql" >>'${log}'
case "$sql" in
  *pg_database_size*) echo "${o.dbMb * MB} ${Math.min(o.dbMb, 1024) * MB}" ;;
  *"FROM PROGRAM"*) ${o.dbFreeMb === null ? 'echo "must be superuser" >&2; exit 1' : `echo ${o.dbFreeMb * 1024}`} ;;
  *"CREATE DATABASE"*) exit 1 ;;
esac
`,
    )
    writeFileSync(path.join(bin, 'df'), `#!/bin/bash\necho header; echo "/dev/x 1 1 ${o.backupFreeMb * 1024} 1% /"\n`)
    for (const f of ['psql', 'df']) chmodSync(path.join(bin, f), 0o755)
    const r = spawnSync('bash', [SCRIPT], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BACKUP_ROOT: path.join(dir, 'backups'), BACKUP_CTL_DIR: path.join(dir, 'ctl'), BACKUP_MIN_FREE_MB: '256' },
    })
    const sql = readFileSync(log, 'utf8')
    const status = JSON.parse(readFileSync(path.join(dir, 'backups/status.json'), 'utf8')) as Record<string, { message?: string; ok?: boolean; at?: string } | null>
    return { code: r.status, err: r.stderr, created: sql.includes('CREATE DATABASE'), status }
  }

  it('no room on the database volume: nothing is created, the reason is recorded, the last result stays', () => {
    const last = { at: '2026-01-01T00:00:00Z', ok: true }
    // 500 MiB twice (copy + log) + 256 = 1256 needed
    const r = run({ dbMb: 500, dbFreeMb: 1255, backupFreeMb: 999_999, status: { lastRestoreTest: last } })
    assert.equal(r.code, 3, r.err)
    assert.equal(r.created, false)
    assert.equal(r.status.restoreTestSkipped?.message, 'not enough free disk space on the database volume: need ~1256 MiB, have 1255 MiB')
    assert.deepEqual(r.status.lastRestoreTest, last)
    assert.equal(r.status.lastFailure, undefined, 'a skip is not a failed backup')
  })

  it('room: the test starts, and an earlier skip is forgotten once it has a result', () => {
    const r = run({ dbMb: 500, dbFreeMb: 1256, backupFreeMb: 1, status: { restoreTestSkipped: { at: 'x', message: 'y' } } })
    assert.equal(r.created, true)
    assert.equal(r.code, 1)
    assert.equal(r.status.restoreTestSkipped, null)
    assert.match(r.status.lastRestoreTest?.message ?? '', /cannot create database/)
  })

  it('the log of a large database counts up to max_wal_size only', () => {
    assert.equal(run({ dbMb: 5000, dbFreeMb: 5000 + 1024 + 256, backupFreeMb: 1 }).created, true)
    assert.equal(run({ dbMb: 5000, dbFreeMb: 5000 + 1024 + 255, backupFreeMb: 1 }).created, false)
  })

  it('a server that cannot be asked: the backup volume stands in, and the reason says so', () => {
    const r = run({ dbMb: 500, dbFreeMb: null, backupFreeMb: 100 })
    assert.equal(r.code, 3, r.err)
    assert.equal(r.created, false)
    assert.match(r.status.restoreTestSkipped?.message ?? '', /^not enough free disk space on the backup volume \(the database volume could not be measured\): need ~1256 MiB, have 100 MiB$/)
    assert.equal(run({ dbMb: 500, dbFreeMb: null, backupFreeMb: 2000 }).created, true)
  })
})
