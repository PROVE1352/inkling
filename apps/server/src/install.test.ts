// The one-line installer and the `inkling` command (deploy/install.sh, inkling.sh, their .ps1 versions,
// docs/adr/3201-*, 3202-*) against a made-up docker and curl: a small program each that keeps its state in a
// JSON file and writes down every call. No container is started and nothing is downloaded. The real thing runs
// in CI (the `install` job of ci.yml). The bash part is skipped on Windows, the PowerShell part where there is none.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const win = process.platform === 'win32'
/** Without its address: that is whatever port was free. */
const CODE = '/setup?code=ABCD-2345'
const LINK = `http://localhost:3000${CODE}`

/** Both programs in one file: `fake.mjs docker|curl|dig|ss …`. */
const FAKE = String.raw`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
const dir = path.dirname(process.argv[1]), file = path.join(dir, 'state.json')
const [name, ...a] = process.argv.slice(2)
const s = JSON.parse(readFileSync(file, 'utf8'))
const save = () => writeFileSync(file, JSON.stringify(s))
const out = (t) => process.stdout.write(t + '\n')
const end = (code = 0, err = '') => { if (err) process.stderr.write(err + '\n'); process.exit(code) }
appendFileSync(path.join(dir, 'calls.log'), [name, ...a].join(' ').replace(/\n/g, ' ') + '\n')
const env = () => existsSync('.env') ? Object.fromEntries(readFileSync('.env', 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : {}
const joined = a.join(' ')

if (name === 'dig') { if (a.includes('A') && s.dns) out(s.dns); end() }
if (name === 'ss') { if (s.busy && joined.endsWith(':' + s.busy)) out('LISTEN 0 511 0.0.0.0:' + s.busy); end() }
if (name === 'curl') {
  const url = a.find((x) => /^https?:/.test(x)), to = a.includes('-o') ? a[a.indexOf('-o') + 1] : null
  if (s.offline) end(6, 'curl: (6) Could not resolve host')
  if (url.endsWith('/releases/latest')) { process.stdout.write('https://github.com/PROVE1352/inkling/releases/tag/v' + s.newest); end() }
  if (url.includes('checkip')) { out(s.ip ?? '203.0.113.7'); end() }
  const m = /^https:\/\/raw\.githubusercontent\.com\/PROVE1352\/inkling\/v([0-9.]+)\/(.+)$/.exec(url)
  if (m) {
    if (m[1] === '0.29.1' || s.missing === m[2]) end(22, 'curl: (22) 404')
    let body = readFileSync(path.join(s.repo, m[2]), 'latin1').replace(/\r\n/g, '\n')
    if (s.cut === m[2]) body = body.slice(0, body.length >> 1)
    writeFileSync(to, body, 'latin1'); end()
  }
  end(s.publicDown ? 7 : 0)
}

if (s.off && !(a[0] === 'compose' && a[1] === 'version')) end(1, 'Cannot connect to the Docker daemon')
if (a[0] === 'info') { if (joined.includes('MemTotal')) out(String(s.memory ?? 8e9)); end() }
if (a[0] === 'volume') {
  const label = /project=(\S+)/.exec(joined)?.[1]
  if (a[1] === 'ls') s.volumes.filter((v) => !label || v.startsWith(label + '_')).forEach(out)
  if (a[1] === 'rm') { s.volumes = s.volumes.filter((v) => !a.includes(v)); save() }
  end()
}
if (a[0] === 'ps') { if (joined.includes('service=')) end(); out(joined.includes('label=') ? s.foreign ?? '' : s.otherDir ?? ''); end() }
if (a[0] === 'inspect') { out(joined.includes('Mounts') ? 'x_inkling-data' : joined.includes('Config.Image') ? 'postgres:16' : s.crashed ? '7 exited' : '0 running'); end() }
if (a[0] === 'cp') end()
if (a[0] === 'run') { out('3'); end() }
if (a[0] !== 'compose') end(1, 'fake docker: ' + joined)
const [cmd, ...r] = a.slice(1), e = env()
if (cmd === 'version') out(s.compose ?? '2.30.1')
else if (cmd === 'pull') { appendFileSync(path.join(dir, 'pulled.log'), (process.env.INKLING_VERSION ?? e.INKLING_VERSION) + '\n'); if (s.pullFails) end(1, 'manifest unknown') }
else if (cmd === 'up') {
  const p = e.COMPOSE_PROJECT_NAME + '_'
  for (const v of ['inkling-db', 'inkling-data', 'inkling-backups']) if (!s.volumes.includes(p + v)) s.volumes.push(p + v)
  if (!r.includes('backup')) {
    s.up = e.INKLING_VERSION; s.tunnel = e.COMPOSE_FILE.includes('tunnel'); s.crashed = s.broken === e.INKLING_VERSION
    s.key = readFileSync('.env', 'utf8').match(/^TS_AUTHKEY=(.*)$/m)?.[1]
    if (s.tunnel && s.tunnelRefuses) { save(); end(1, 'service "tunnel-check" did not complete successfully') }
  }
  s.backup = true; save()
} else if (cmd === 'ps') {
  if (r.includes('--services')) { if (s.backup) out('backup'); if (s.up && !s.crashed) out('app'); out('db') }
  else if (r.at(-1) === 'backup' ? s.backup : s.up) out('cid')
} else if (cmd === 'stop') { s.up = null; if (!r.length) s.backup = false; save() }
else if (cmd === 'down') { s.up = null; s.backup = false; if (r.includes('-v')) s.volumes = s.volumes.filter((v) => !v.startsWith(e.COMPOSE_PROJECT_NAME + '_inkling-')); save() }
else if (cmd === 'logs') {
  if (joined.includes('tunnel-check')) out('[tunnel] not opened: ' + s.tunnelRefuses)
  else {
    const base = e.PUBLIC_URL
    out('[inkling]   ' + base + '${LINK.replace('ABCD', 'OLDX').slice(21)}'); out('[inkling]   ' + base + '${LINK.slice(21)}')
    out('[inkling]   (setup code ABCD-2345 — works once)')
    // what a stranger can put into the log by asking for an address
    out(JSON.stringify({ level: 30, req: { url: '/?q=https://evil.example/setup?code=AAAA-BBBB' } }))
    out('[inkling]   https://evil.example/setup?code=AAAA-BBBB'); out('[inkling] refused ' + base + '/setup?code=CCCC-DDDD')
  }
} else if (cmd === 'exec') {
  const line = r.join(' ')
  if (r[1] === 'app') {
    if (!s.up || s.crashed) end(1)
    if (line.includes('/api/auth/mode')) out(JSON.stringify({ signupKeyRequired: true, setupPending: !s.account }))
    else if (line.includes('/api/version')) out(JSON.stringify({ version: s.up }))
    else out('{"ok":true}')
  } else if (r[1] === 'tunnel') {
    if (line.includes('funnel status')) out((s.opened ?? e.PUBLIC_URL) + ' (Funnel on)')
    else if (!s.tunnel || s.tunnelStuck) end(1)
  } else if (!s.backup) end(1, 'service "backup" is not running')
  else if (line.includes('backup-run.sh')) { if (s.backupFails) end(1, 'FAILED: disk full'); s.last = '2026-12-31T03:00:00Z'; save(); process.stderr.write('ok set=20261231-030000\n') }
  else if (line.includes('helper.sh latest')) out('20261231-030000')
  else if (line.includes('helper.sh manifest')) { if (s.setGone) end(1); out(JSON.stringify({ createdAt: 'x', kind: 'manual', totalBytes: 1, encrypted: true, app: { version: '0.45.0', migration: 'm' }, db: { migrationsApplied: 80 }, consistency: { gapSeconds: 0 }, data: { entries: 4 } })) }
  else if (line.includes('cat /backups/status.json')) out(JSON.stringify(s.last ? { lastSuccess: { at: s.last }, lastFailure: s.lastFailure } : {}))
  else if (r[2] === 'bash' && r[3] === '-c') out((s.last ?? '') + '|' + (s.last ? s.hours ?? 5 : '') + '|' + (s.lastFailure?.message ?? ''))
} else if (!['restart', 'start', 'cp', 'rm'].includes(cmd)) end(1, 'fake compose: ' + joined)
end()
`

type State = Record<string, unknown> & { volumes: string[] }
let work = ''
let home = ''
let bin = ''
const dir = () => path.join(home, 'inkling')
const state = (): State => JSON.parse(readFileSync(path.join(bin, 'state.json'), 'utf8'))
const set = (change: Record<string, unknown>) => writeFileSync(path.join(bin, 'state.json'), JSON.stringify({ ...(existsSync(path.join(bin, 'state.json')) ? state() : { repo, newest: '0.45.0', volumes: [] }), ...change }))
const calls = () => (existsSync(path.join(bin, 'calls.log')) ? readFileSync(path.join(bin, 'calls.log'), 'utf8') : '')
const forgetCalls = () => writeFileSync(path.join(bin, 'calls.log'), '')
const env = (): Record<string, string> => Object.fromEntries(readFileSync(path.join(dir(), '.env'), 'utf8').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))

const fresh = () => {
  work = mkdtempSync(path.join(tmpdir(), 'inkling install '))
  home = path.join(work, 'home')
  bin = path.join(work, 'bin')
  mkdirSync(home)
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'fake.mjs'), FAKE)
  for (const n of ['docker', 'curl', 'dig', 'ss']) {
    writeFileSync(path.join(bin, n), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'fake.mjs')}" ${n} "$@"\n`)
    chmodSync(path.join(bin, n), 0o755)
  }
  writeFileSync(path.join(bin, 'docker.cmd'), `@"${process.execPath}" "${path.join(bin, 'fake.mjs')}" docker %*\r\n`)
  set({})
}
const cleanEnv = (more: Record<string, string> = {}) => {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(COMPOSE_|INKLING_|TS_|LC_|LANG|DOMAIN|PUBLIC_URL|NODE_ENV|DATABASE_URL|HOME$|USERPROFILE$|PATH$)/i.test(k)))
  return { ...base, HOME: home, USERPROFILE: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, INKLING_LANG: 'en', INKLING_POLL: '0.02', INKLING_WAIT: '3', INKLING_WAIT_PUBLIC: '1', ...more } as Record<string, string>
}
const result = (r: { status: number | null; stdout: string; stderr: string }) => ({ code: r.status, text: r.stdout + r.stderr, out: r.stdout })

describe('the list of files', () => {
  it('deploy/files.sha256 is current (node scripts/deploy-files.mjs --write)', async () => {
    const { listIsCurrent } = (await import(new URL('../../../scripts/deploy-files.mjs', import.meta.url).href)) as { listIsCurrent: () => boolean }
    assert.equal(listIsCurrent(), true)
  })
  it('holds every file the compose files mount', () => {
    const list = readFileSync(path.join(repo, 'deploy/files.sha256'), 'utf8')
    for (const f of ['compose.yaml', 'compose.local.yaml', 'deploy/compose.caddy.yaml', 'deploy/compose.tunnel.yaml', 'deploy/compose.tunnel-cloudflare.yaml']) {
      assert.ok(list.includes(`  ${f}\n`), f)
      for (const m of readFileSync(path.join(repo, f), 'utf8').matchAll(/^\s+- \.\/([\w./-]+):/gm)) assert.ok(list.includes(`  ${m[1]}`), `${f} mounts ${m[1]}`)
    }
  })
  it('install.ps1 is ASCII, inkling.ps1 starts with a UTF-8 mark', () => {
    assert.ok(readFileSync(path.join(repo, 'deploy/install.ps1')).every((b) => b < 128))
    assert.deepEqual([...readFileSync(path.join(repo, 'deploy/inkling.ps1')).subarray(0, 3)], [0xef, 0xbb, 0xbf])
  })
})

describe('install.sh and inkling', { skip: win && 'needs bash' }, () => {
  beforeEach(fresh)
  const done = () => rmSync(work, { recursive: true, force: true })
  // As people run it: the script comes through a pipe. `detached` starts a new session, so /dev/tty cannot be opened even when the tests run in a terminal.
  const install = (args: string[] = [], more: Record<string, string> = {}, script = readFileSync(path.join(repo, 'deploy/install.sh'), 'utf8')) =>
    result(spawnSync('bash', ['-s', '--', ...args], { input: script, cwd: home, env: cleanEnv(more), encoding: 'utf8', ...({ detached: true } as object) }))
  const inkling = (args: string[], more: Record<string, string> = {}) => result(spawnSync(path.join(dir(), 'inkling'), args, { cwd: work, env: cleanEnv(more), encoding: 'utf8', ...({ detached: true } as object) }))
  /** With a terminal: python opens one and answers each prompt when it appears. */
  const typed = (command: string[], answers: [string, string][]) => {
    const py = `
import json, os, pty, sys
answers, command = json.loads(sys.argv[1]), sys.argv[2:]
seen = b''
pid, fd = pty.fork()
if pid == 0: os.execvp(command[0], command)
while True:
    try: data = os.read(fd, 4096)
    except OSError: break
    if not data: break
    os.write(1, data); seen += data
    while answers and answers[0][0].encode() in seen:
        prompt, reply = answers.pop(0)
        seen = seen.split(prompt.encode(), 1)[1]
        os.write(fd, (reply + '\\n').encode())
status = os.waitpid(pid, 0)[1]
sys.exit(3 if answers else os.WEXITSTATUS(status))`
    return result(spawnSync('python3', ['-c', py, JSON.stringify(answers), ...command], { cwd: home, env: cleanEnv(), encoding: 'utf8' }))
  }
  const python = spawnSync('python3', ['-c', 'import pty']).status === 0

  it('this computer: one line, a finished .env, the link, the passphrase once', () => {
    const r = install(['--yes'], { NODE_ENV: 'development', DOMAIN: 'wrong.example.com' })
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /Downloading Inkling 0\.45\.0: \d+ small files from https:\/\/raw\.githubusercontent\.com\/PROVE1352\/inkling\/v0\.45\.0/)
    const e = env()
    assert.ok(r.text.includes(`   ${e.PUBLIC_URL}${CODE}\n`), r.text)
    assert.ok(!r.text.includes('evil.example'))
    assert.equal(e.COMPOSE_FILE, 'compose.yaml:compose.local.yaml')
    assert.equal(e.INKLING_VERSION, '0.45.0')
    assert.match(e.INKLING_PORT, /^127\.0\.0\.1:\d+$/)
    assert.equal(e.PUBLIC_URL, `http://localhost:${e.INKLING_PORT.split(':')[1]}`)
    assert.match(e.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/)
    assert.match(e.APP_SECRET_KEY, /^[0-9a-f]{64}$/)
    assert.match(e.BACKUP_PASSPHRASE, /^([A-Z2-9]{4}-){6}[A-Z2-9]{4}$/)
    assert.equal(statSync(path.join(dir(), '.env')).mode & 0o777, 0o600)
    assert.equal(r.text.split(e.BACKUP_PASSPHRASE).length, 2)
    for (const secret of [e.POSTGRES_PASSWORD, e.APP_SECRET_KEY]) assert.ok(!r.text.includes(secret))
    for (const secret of [e.POSTGRES_PASSWORD, e.APP_SECRET_KEY, e.BACKUP_PASSPHRASE]) assert.ok(!calls().includes(secret))
    assert.ok(!existsSync(path.join(dir(), '.download')))
    done()
  })

  it('again: nothing is downloaded and .env stays as it is', () => {
    install(['--yes'])
    set({ account: true })
    const before = readFileSync(path.join(dir(), '.env'), 'utf8')
    forgetCalls()
    const r = install(['--yes'])
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /already installed/)
    assert.equal(readFileSync(path.join(dir(), '.env'), 'utf8'), before)
    assert.doesNotMatch(calls(), /githubusercontent/)
    assert.ok(!r.text.includes(env().BACKUP_PASSPHRASE), 'the passphrase is shown only until there is an account')
    done()
  })

  it('without a terminal and without --yes it asks for an option', () => {
    const r = install()
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /There is no terminal/)
    assert.ok(!existsSync(path.join(dir(), '.env')))
    assert.doesNotMatch(calls(), /compose up/)
    done()
  })

  it('Korean when the system is Korean, English otherwise', () => {
    assert.match(install(['--yes'], { INKLING_LANG: '', LANG: 'ko_KR.UTF-8' }).text, /계정을 만드세요/)
    assert.equal(env().DEFAULT_LOCALE, 'ko')
    assert.match(inkling(['status'], { INKLING_LANG: '', LANG: 'C.UTF-8' }).text, /Last backup/)
    done()
  })

  it('a download that breaks off runs nothing, wherever it is cut', () => {
    const script = readFileSync(path.join(repo, 'deploy/install.sh'), 'utf8')
    const cuts = [...Array.from({ length: 8 }, (_, i) => Math.floor((script.length * (i + 1)) / 9)), ...Array.from({ length: 8 }, (_, i) => script.length - 2 - 5 * i)]
    for (const n of cuts) install(['--yes'], {}, script.slice(0, n))
    assert.equal(calls(), '')
    assert.ok(!existsSync(dir()))
    done()
  })

  it('a damaged or missing file stops it before anything is in place, and the next run works', () => {
    set({ cut: 'compose.yaml' })
    let r = install(['--yes'])
    assert.equal(r.code, 1)
    assert.match(r.text, /do not match their checksums/)
    set({ cut: null, missing: 'deploy/backup.sh' })
    r = install(['--yes'])
    assert.equal(r.code, 1)
    assert.match(r.text, /Download failed: deploy\/backup\.sh/)
    assert.ok(!existsSync(path.join(dir(), 'compose.yaml')))
    set({ missing: null })
    assert.equal(install(['--yes']).code, 0)
    assert.match(install(['--yes', '--version', '0.29.1', '--dir', 'old']).text, /before 0\.45/)
    done()
  })

  it('leaves alone a checkout, a folder with something else, and a .env it did not write', () => {
    mkdirSync(path.join(dir(), '.git'), { recursive: true })
    writeFileSync(path.join(dir(), 'compose.yaml'), 'mine')
    let r = install(['--yes'])
    assert.equal(r.code, 1)
    assert.match(r.text, /Inkling from Git/)
    assert.equal(readFileSync(path.join(dir(), 'compose.yaml'), 'utf8'), 'mine')
    mkdirSync(path.join(home, 'photos'))
    writeFileSync(path.join(home, 'photos/a.jpg'), '')
    r = install(['--yes', '--dir', path.join(home, 'photos')])
    assert.equal(r.code, 1)
    assert.match(r.text, /holds something else/)
    assert.equal(calls(), '')
    done()
  })

  it('an Inkling whose data is already on this machine: no second, empty one', () => {
    for (const v of ['nodian_nodian-db', 'inkling_inkling-db', 'inkling-local_inkling-db']) {
      set({ volumes: [v] })
      const r = install(['--yes'])
      assert.equal(r.code, 1, v)
      assert.ok(r.text.includes(v), r.text)
      assert.equal(/0\.18/.test(r.text), v.endsWith('nodian-db'))
      assert.ok(!existsSync(path.join(dir(), '.env')))
    }
    assert.doesNotMatch(calls(), /compose (up|pull)/)
    // a second one on purpose
    const r = install(['--yes', '--name', 'inkling2', '--dir', path.join(home, 'two')])
    assert.equal(r.code, 0, r.text)
    done()
  })

  it('a project of the same name that is not an Inkling: stops, and deleting never takes its volumes', () => {
    for (const trouble of [{ volumes: ['inkling_pgdata'] }, { volumes: [], foreign: 'cid9' }]) {
      set(trouble)
      const r = install(['--yes'])
      assert.equal(r.code, 1, r.text)
      assert.match(r.text, /--name inkling2/)
      assert.ok(!existsSync(path.join(dir(), '.env')))
    }
    assert.doesNotMatch(calls(), /compose (up|pull)/)
    set({ foreign: null })
    assert.equal(install(['--yes']).code, 0)
    set({ volumes: [...state().volumes, 'inkling_pgdata', 'inkling_caddy-data', 'inkling_inkling-tunnel-state'] }) // came later
    assert.equal(inkling(['uninstall', '--data', '--confirm', 'inkling']).code, 0)
    assert.deepEqual(state().volumes, ['inkling_pgdata'])
    assert.doesNotMatch(calls(), /remove-orphans/)
    done()
  })

  it('options on an install that is already there are named as not used', () => {
    install(['--yes'])
    const r = install(['--domain', 'notes.example.com', '--yes'])
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /not used: --domain notes\.example\.com\n/)
    assert.equal(env().DOMAIN, '')
    assert.match(install(['--yes', '--dir', path.join(home, 'x'), '--version', '0.45.0\nSIGNUP_REQUIRE_KEY=0']).text, /Not a release/)
    done()
  })

  // A full disk: what awk wrote is cut off, and it may or may not say so. The menu matters: `set -e` is off in `(command) || true`.
  for (const code of [2, 0]) {
    it(`a full disk never costs .env (awk ends with ${code})`, { skip: !python && 'needs python3' }, () => {
      install(['--yes'])
      set({ account: true, newest: '0.46.0' })
      const before = readFileSync(path.join(dir(), '.env'), 'utf8')
      const awk = spawnSync('sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).stdout.trim()
      writeFileSync(path.join(bin, 'awk'), `#!/bin/sh\nif [ -n "$N" ]; then "${awk}" "$@" | head -c 300; exit ${code}; fi\nexec "${awk}" "$@"\n`)
      chmodSync(path.join(bin, 'awk'), 0o755)
      const menu = typed([path.join(dir(), 'inkling')], [['leave):', '1'], ['[y/N]', 'y'], ['leave):', '']])
      assert.match(menu.text, /Could not write/)
      assert.equal(readFileSync(path.join(dir(), '.env'), 'utf8'), before)
      assert.ok(!existsSync(path.join(dir(), '.env.new')))
      assert.equal(inkling(['tunnel', 'on', '--address', 'inkling.tail1234.ts.net'], { TS_AUTHKEY: 'tskey-auth-SECRET' }).code, 1)
      assert.equal(readFileSync(path.join(dir(), '.env'), 'utf8'), before)
      done()
    })
  }

  it('files that cannot be copied stop the update from the menu too', { skip: !python && 'needs python3' }, () => {
    install(['--yes'])
    set({ account: true, newest: '0.46.0' })
    writeFileSync(path.join(bin, 'cp'), '#!/bin/sh\ncase "$*" in *restore.sh.new) echo "cp: No space left on device" >&2; exit 1 ;; esac\nexec /bin/cp "$@"\n')
    chmodSync(path.join(bin, 'cp'), 0o755)
    const menu = typed([path.join(dir(), 'inkling')], [['leave):', '1'], ['[y/N]', 'y'], ['leave):', '']])
    assert.match(menu.text, /nothing was updated/)
    assert.equal(env().INKLING_VERSION, '0.45.0')
    assert.equal(state().up, '0.45.0')
    done()
  })

  it('Docker missing, stopped or old: says what to do', () => {
    set({ off: true })
    assert.match(install(['--yes']).text, /Docker is not running/)
    set({ off: false, compose: '2.20.3' })
    assert.match(install(['--yes']).text, /Compose 2\.24 or newer/)
    rmSync(path.join(bin, 'docker'))
    const r = install(['--yes'], { PATH: `${bin}:/usr/bin:/bin` })
    if (!existsSync('/usr/bin/docker')) assert.match(r.text, /Docker is not installed.*https:\/\/docs\.docker\.com/)
    done()
  })

  it('a server: https settings and no question', () => {
    set({ dns: '203.0.113.7' })
    const r = install(['--domain', 'https://Notes.Example.com/', '--yes'])
    assert.equal(r.code, 0, r.text)
    const e = env()
    assert.equal(e.PUBLIC_URL, 'https://notes.example.com')
    assert.equal(e.DOMAIN, 'notes.example.com')
    assert.ok(r.text.includes(`   https://notes.example.com${CODE}\n`) && !r.text.includes('evil.example'), r.text)
    assert.equal(e.COMPOSE_FILE, 'compose.yaml:deploy/compose.caddy.yaml')
    assert.match(r.text, /claude mcp add --transport http inkling https:\/\/notes\.example\.com\/mcp\n/)
    done()
  })

  it('a server that is not ready: every problem in one line, nothing started', () => {
    set({ dns: '198.51.100.9', busy: 80, memory: 5e8 })
    const r = install(['--domain', 'notes.example.com', '--yes'])
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /notes\.example\.com leads to 198\.51\.100\.9, but this server is .*203\.0\.113\.7/)
    assert.match(r.text, /Port 80 is taken/)
    assert.match(r.text, /476 MB of memory/)
    assert.ok(!existsSync(path.join(dir(), '.env')))
    assert.doesNotMatch(calls(), /compose up/)
    set({ dns: '' })
    assert.match(install(['--domain', 'notes.example.com', '--yes']).text, /has no address yet/)
    done()
  })

  it('typed: Enter alone is this computer', { skip: !python && 'needs python3' }, () => {
    const script = path.join(repo, 'deploy/install.sh')
    const r = typed(['bash', '-c', `cat "${script}" | bash`], [['[1]:', '']])
    assert.equal(r.code, 0, r.text)
    assert.equal(env().COMPOSE_FILE, 'compose.yaml:compose.local.yaml')
    done()
  })

  it('typed: the tunnel asks for address and key, the key is never shown and does not stay', { skip: !python && 'needs python3' }, () => {
    set({ account: true })
    const r = typed(['bash', path.join(repo, 'deploy/install.sh')], [['[1]:', '3'], ['ts.net):', 'tail1234.ts.net'], ['before):', 'tskey-auth-SECRET']])
    assert.equal(r.code, 0, r.text)
    assert.match(r.text, /Open to others: https:\/\/inkling\.tail1234\.ts\.net/)
    assert.ok(!r.text.includes('SECRET') && !calls().includes('SECRET'))
    assert.equal(state().key, 'tskey-auth-SECRET', 'docker compose got it from .env')
    const e = env()
    assert.equal(e.TS_AUTHKEY, '')
    assert.equal(e.COMPOSE_FILE, 'compose.yaml:deploy/compose.tunnel.yaml')
    const off = inkling(['tunnel', 'off'])
    assert.equal(off.code, 0, off.text)
    assert.equal(env().COMPOSE_FILE, 'compose.yaml:compose.local.yaml')
    assert.match(env().PUBLIC_URL, /^http:\/\/localhost:/)
    done()
  })

  it('the tunnel waits for the first account and falls back to this computer when it cannot open', () => {
    install(['--yes'])
    const on = ['tunnel', 'on', '--address', 'inkling.tail1234.ts.net']
    let r = inkling(on, { TS_AUTHKEY: 'tskey-auth-SECRET' })
    assert.equal(r.code, 1)
    assert.match(r.text, /First create your account/)
    for (const trouble of [{ tunnelRefuses: 'anyone could sign up' }, { tunnelRefuses: null, tunnelStuck: true }, { tunnelStuck: false, opened: 'https://inkling-1.tail1234.ts.net' }]) {
      set({ account: true, ...trouble })
      r = inkling(on, { TS_AUTHKEY: 'tskey-auth-SECRET' })
      assert.equal(r.code, 1, r.text)
      assert.match(r.text, /anyone could sign up|did not let this computer in|gave the address https:\/\/inkling-1/)
      const e = env()
      assert.deepEqual([e.COMPOSE_FILE, e.TS_AUTHKEY, /^http:\/\/localhost/.test(e.PUBLIC_URL)], ['compose.yaml:compose.local.yaml', '', true])
      assert.ok(!r.text.includes('SECRET'))
    }
    done()
  })

  it('update: image, backup, files, start, in this order', () => {
    install(['--yes'])
    assert.match(inkling(['update', '--yes']).text, /is the newest release/)
    set({ newest: '0.46.0', account: true })
    assert.match(inkling(['update', '--check']).text, /Installed: 0\.45\.0 {4}New: 0\.46\.0\n.*releases\/tag\/v0\.46\.0/)
    writeFileSync(path.join(dir(), 'compose.yaml'), `${readFileSync(path.join(dir(), 'compose.yaml'), 'utf8')}# mine\n`)
    forgetCalls()
    const r = inkling(['update', '--yes'])
    assert.equal(r.code, 0, r.text)
    const log = calls()
    const at = ['v0.46.0/deploy/files.sha256', 'compose pull app', 'backup-run.sh --kind', 'compose up -d --no-build\n'].map((x) => log.indexOf(x))
    assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), log)
    assert.match(readFileSync(path.join(bin, 'pulled.log'), 'utf8'), /0\.46\.0\n$/)
    assert.equal(env().INKLING_VERSION, '0.46.0')
    assert.match(r.text, /You changed compose\.yaml/)
    assert.match(readFileSync(path.join(dir(), '.previous/compose.yaml'), 'utf8'), /# mine\n$/)
    assert.doesNotMatch(readFileSync(path.join(dir(), 'compose.yaml'), 'utf8'), /# mine/)
    assert.match(inkling(['update', '--version', '0.45.0', '--yes']).text, /does not go back/)
    done()
  })

  it('update: when the backup or the download fails, everything stays as it was', () => {
    install(['--yes'])
    for (const trouble of [{ newest: '0.46.0', backupFails: true }, { backupFails: false, pullFails: true }, { pullFails: false, cut: 'deploy/restore.sh' }]) {
      set(trouble)
      forgetCalls()
      const r = inkling(['update', '--yes'])
      assert.equal(r.code, 1, r.text)
      assert.equal(env().INKLING_VERSION, '0.45.0')
      assert.doesNotMatch(calls(), /compose up -d --no-build\n/)
      assert.ok(!existsSync(path.join(dir(), '.previous')))
    }
    done()
  })

  it('update: a release that does not start is stopped, the old one is not started by itself, rollback brings it back', () => {
    install(['--yes'])
    set({ newest: '0.46.0', broken: '0.46.0', account: true })
    let r = inkling(['update', '--yes'])
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /0\.46\.0 did not start/)
    assert.match(r.text, /Go back to 0\.45\.0 with that backup: .*inkling'? rollback/)
    assert.equal(env().INKLING_VERSION, '0.46.0')
    assert.match(calls(), /compose stop app\n$/)

    set({ setGone: true })
    assert.match(inkling(['rollback', '--yes']).text, /Nothing was changed/)
    assert.equal(env().INKLING_VERSION, '0.46.0')
    set({ setGone: false })
    forgetCalls()
    r = inkling(['rollback', '--yes'])
    assert.equal(r.code, 0, r.text)
    assert.equal(env().INKLING_VERSION, '0.45.0')
    const log = calls()
    assert.ok(log.indexOf('restore-helper.sh db 20261231-030000') < log.indexOf('compose up -d --no-build\n'), 'the database first, then the old release')
    assert.equal(state().up, '0.45.0')
    assert.match(inkling(['rollback', '--yes']).text, /no update to undo/)
    done()
  })

  it('update: over a failed one it points to rollback and keeps the way back', () => {
    install(['--yes'])
    set({ newest: '0.46.0', broken: '0.46.0', account: true })
    inkling(['update', '--yes'])
    const info = () => readFileSync(path.join(dir(), '.previous/info'), 'utf8')
    const kept = info()
    for (const newest of ['0.46.0', '0.47.0']) {
      set({ newest })
      const r = inkling(['update', '--yes'])
      assert.equal(r.code, 1, r.text)
      assert.match(r.text, /inkling'? rollback/)
      assert.equal(info(), kept)
      assert.equal(env().INKLING_VERSION, '0.46.0')
    }
    // one that worked and was stopped on purpose is no failure
    assert.equal(inkling(['rollback', '--yes']).code, 0)
    assert.equal(inkling(['update', '--yes']).code, 0)
    inkling(['stop'])
    set({ newest: '0.48.0' })
    const r = inkling(['update', '--yes'])
    assert.equal(r.code, 0, r.text)
    done()
  })

  it('update: cut off while the files are replaced, the next one still keeps the old files', () => {
    install(['--yes'])
    const next = path.join(work, 'next')
    for (const f of readFileSync(path.join(repo, 'deploy/files.sha256'), 'utf8').trim().split('\n').map((l) => l.slice(66))) {
      mkdirSync(path.dirname(path.join(next, f)), { recursive: true })
      writeFileSync(path.join(next, f), readFileSync(path.join(repo, f)))
    }
    const file = path.join(next, 'compose.yaml')
    writeFileSync(file, `${readFileSync(file, 'utf8')}# NEW\n`)
    const sum = createHash('sha256').update(readFileSync(file)).digest('hex')
    writeFileSync(path.join(next, 'deploy/files.sha256'), readFileSync(path.join(repo, 'deploy/files.sha256'), 'utf8').replace(/^[0-9a-f]{64}(?= {2}compose\.yaml$)/m, sum))
    set({ repo: next, newest: '0.46.0', account: true })
    writeFileSync(path.join(bin, 'mv'), '#!/bin/sh\n/bin/mv "$@"\ncase "$*" in *"compose.yaml.new compose.yaml") [ -e "$0.done" ] || { : >"$0.done"; kill -9 $PPID; } ;; esac\n')
    chmodSync(path.join(bin, 'mv'), 0o755)
    inkling(['update', '--yes'])
    assert.equal(env().INKLING_VERSION, '0.45.0')
    const r = inkling(['update', '--yes'])
    assert.equal(r.code, 0, r.text)
    assert.equal(env().INKLING_VERSION, '0.46.0')
    assert.match(readFileSync(path.join(dir(), 'compose.yaml'), 'utf8'), /# NEW\n$/)
    assert.doesNotMatch(readFileSync(path.join(dir(), '.previous/compose.yaml'), 'utf8'), /# NEW/)
    done()
  })

  it('the tunnel: stopped half-way, the key is gone and Inkling is back on this computer', async () => {
    install(['--yes'])
    set({ account: true, tunnelStuck: true })
    const p = spawn(path.join(dir(), 'inkling'), ['tunnel', 'on', '--address', 'inkling.tail1234.ts.net'], { env: cleanEnv({ TS_AUTHKEY: 'tskey-auth-SECRET', INKLING_WAIT_PUBLIC: '30' }), stdio: 'ignore' })
    const ended = new Promise((r) => p.on('close', r))
    for (let i = 0; i < 200 && !/exec -T tunnel wget/.test(calls()); i++) await new Promise((r) => setTimeout(r, 50))
    assert.equal(env().TS_AUTHKEY, 'tskey-auth-SECRET')
    p.kill('SIGTERM')
    await ended
    const e = env()
    assert.deepEqual([e.COMPOSE_FILE, e.TS_AUTHKEY, /^http:\/\/localhost/.test(e.PUBLIC_URL)], ['compose.yaml:compose.local.yaml', '', true])
    assert.equal(state().tunnel, false)
    done()
  })

  it('status and doctor: --json has fixed ids, states and commands', () => {
    install(['--yes'])
    set({ newest: '0.46.0', last: '2026-12-31T03:00:00Z', hours: 60 })
    type Item = { id: string; state: string; message: string; fix: string | null; command: string | null }
    const json = (c: string) => {
      const r = inkling([c, '--json'])
      const j = JSON.parse(r.out) as { schema: number; command: string; ok: boolean; items: Item[] }
      assert.deepEqual([j.schema, j.command, j.ok], [1, c, r.code === 0])
      return Object.fromEntries(j.items.map((i) => [i.id, i]))
    }
    assert.deepEqual(Object.keys(json('status')), ['docker', 'version', 'update', 'app', 'address', 'backup'])
    const d = json('doctor')
    assert.deepEqual(Object.keys(d), ['docker', 'settings', 'version', 'update', 'app', 'account', 'address', 'ports', 'backup', 'backup_passphrase', 'disk', 'memory'])
    assert.equal(d.update.state, 'warn')
    assert.match(d.update.command!, /inkling'? update$/)
    assert.equal(d.backup.state, 'warn')
    assert.equal(d.app.fix, null)
    set({ lastFailure: { message: 'no "space" left\\' } })
    assert.equal(json('doctor').backup.message, 'The last backup failed: no "space" left\\')
    chmodSync(path.join(dir(), '.env'), 0o644)
    assert.equal(json('doctor').settings.state, 'warn')
    set({ off: true })
    assert.equal(json('doctor').docker.state, 'fail')
    const text = inkling(['doctor'])
    assert.equal(text.code, 1)
    assert.match(text.text, /^fail {2}Docker is not running\n/)
    done()
  })

  it('doctor on a server looks at the domain and the certificate', () => {
    set({ dns: '203.0.113.7' })
    install(['--domain', 'notes.example.com', '--yes'])
    set({ dns: '198.51.100.9', publicDown: true })
    const r = inkling(['doctor'])
    assert.equal(r.code, 1)
    assert.match(r.text, /fail {2}notes\.example\.com leads to 198\.51\.100\.9/)
    assert.match(r.text, /fail {2}https:\/\/notes\.example\.com does not answer/)
    done()
  })

  it('without a command: the state in three lines, and a menu only on a terminal', { skip: !python && 'needs python3' }, () => {
    install(['--yes'])
    set({ last: '2026-12-31T03:00:00Z', account: true })
    const plain = inkling([])
    assert.match(plain.text, /^\nInkling 0\.45\.0 \(newest\)\nAddress: http:\/\/localhost:\d+\nLast backup: 2026-12-31T03:00:00Z \(5 hours ago\)\n$/)
    const menu = typed([path.join(dir(), 'inkling')], [['leave):', '2'], ['leave):', '5'], ['leave):', '9'], ['leave):', '']])
    assert.equal(menu.code, 0, menu.text)
    assert.match(menu.text, /1\) Update[\s\S]*6\) Open it to others[\s\S]*Backed up\.[\s\S]*Stopped\.[\s\S]*5\) Start[\s\S]*Choose a number/)
    done()
  })

  it('uninstall keeps the notes; deleting them takes the name', () => {
    install(['--yes'])
    let r = inkling(['uninstall', '--yes'])
    assert.equal(r.code, 0, r.text)
    assert.doesNotMatch(calls(), /down -v|volume rm/)
    assert.equal(state().volumes.length, 3)
    assert.equal(inkling(['start']).code, 0)
    for (const args of [['--yes'], ['--confirm', 'something']]) {
      r = inkling(['uninstall', '--data', ...args])
      assert.equal(r.code, 1, r.text)
      assert.equal(state().volumes.length, 3)
    }
    r = inkling(['uninstall', '--data', '--confirm', 'inkling'])
    assert.equal(r.code, 0, r.text)
    assert.equal(state().volumes.length, 0)
    assert.ok(existsSync(path.join(dir(), '.env')), 'it opens the backups that were copied out')
    done()
  })

  it('the other commands', () => {
    install(['--yes'])
    assert.ok(lstatSync(path.join(dir(), 'inkling')).isSymbolicLink())
    assert.match(inkling(['login']).text, /inklingctl/)
    assert.equal(inkling(['nonsense']).code, 2)
    inkling(['logs', '-f'])
    assert.match(calls(), /compose logs --tail 100 -f app\n$/)
    assert.equal(inkling(['backup', 'copy', 'out']).code, 0)
    assert.match(calls(), /^docker cp cid:\/backups\/sets\/20261231-030000 \/.*inkling install [^/]*\/out\/$/m, 'the folder is the one it was called from')
    assert.equal(inkling(['link']).code, 0)
    assert.equal(inkling(['link']).code, 0)
    const r = result(spawnSync(path.join(home, '.local/bin/inkling'), ['status'], { cwd: work, env: cleanEnv(), encoding: 'utf8' }))
    assert.equal(r.code, 0, r.text)
    done()
  })
})

const shell = win ? 'powershell' : 'pwsh'
describe('install.ps1 and inkling.ps1', { skip: spawnSync(shell, ['-NoProfile', '-Command', 'exit 0']).status !== 0 && `needs ${shell}` }, () => {
  let server: Server
  let base = ''
  let cut = ''
  before(async () => {
    server = createServer((req, res) => {
      const f = path.join(repo, req.url ?? '')
      if (!existsSync(f)) return void res.writeHead(404).end()
      const body = readFileSync(f, 'latin1').replace(/\r\n/g, '\n')
      res.setHeader('content-type', 'application/octet-stream') // a static host may not know .ps1
      res.end(Buffer.from(req.url === `/${cut}` ? body.slice(0, body.length >> 1) : body, 'latin1'))
    }).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  after(() => server.close())
  beforeEach(fresh)

  // Not spawnSync: the files come from the server in this process
  const ps = (args: string[], more: Record<string, string> = {}) =>
    new Promise<ReturnType<typeof result>>((resolve) => {
      const p = spawn(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { cwd: home, env: cleanEnv({ INKLING_FILES_URL: base, INKLING_RELEASE: '0.45.0', INKLING_DIR: dir(), ...more }), stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''
      p.stdout.on('data', (d) => (stdout += d))
      p.stderr.on('data', (d) => (stderr += d))
      p.on('close', (status) => resolve(result({ status, stdout: stdout.replace(/\r\n/g, '\n'), stderr })))
    })
  const install = (more: Record<string, string> = {}) => ps(['-Command', `Invoke-RestMethod ${base}/deploy/install.ps1 | Invoke-Expression`], { INKLING_YES: '1', ...more })
  const inkling = (args: string[], more: Record<string, string> = {}) => ps(['-File', path.join(dir(), 'deploy/inkling.ps1'), ...args], more)
  const done = () => rmSync(work, { recursive: true, force: true })

  it('installs for this computer, again without changes, and speaks Korean', async () => {
    const r = await install({ INKLING_LANG: 'ko' })
    const e = env()
    assert.ok(r.text.includes(`${e.PUBLIC_URL}${CODE}`) && !r.text.includes('evil.example'), r.text)
    assert.equal(e.COMPOSE_FILE, 'compose.yaml:compose.local.yaml')
    assert.match(e.BACKUP_PASSPHRASE, /^([A-Z2-9]{4}-){6}[A-Z2-9]{4}$/)
    assert.match(e.POSTGRES_PASSWORD, /^[0-9a-f]{48}$/)
    assert.equal(e.DEFAULT_LOCALE, 'ko')
    if (!win) assert.match(r.text, /Inkling 0\.45\.0 받는 중[\s\S]*계정을 만드세요/)
    const before = readFileSync(path.join(dir(), '.env'))
    assert.equal(before[0], '#'.charCodeAt(0), 'no byte order mark')
    assert.match((await install()).text, /already installed/)
    assert.deepEqual(readFileSync(path.join(dir(), '.env')), before)
    done()
  })

  it('stops at a damaged file, a checkout and data that is already there', async () => {
    cut = 'compose.yaml'
    assert.match((await install()).text, /does not match its checksum: compose\.yaml/)
    cut = ''
    set({ volumes: ['nodian_nodian-db'] })
    assert.match((await install()).text, /already an Inkling on this machine: Docker volume nodian_nodian-db/)
    set({ volumes: ['inkling_pgdata'] })
    assert.match((await install()).text, /INKLING_NAME=inkling2/)
    assert.ok(!existsSync(path.join(dir(), '.env')))
    mkdirSync(path.join(dir(), '.git'))
    assert.match((await install()).text, /Inkling from Git/)
    assert.doesNotMatch(calls(), /compose up/)
    done()
  })

  it('status, doctor, backup, update, tunnel, uninstall', async () => {
    await install()
    set({ account: true, last: new Date(Date.now() - 5 * 3600e3 - 60e3).toISOString().replace(/\.\d+/, '') })
    let r = await inkling([])
    assert.match(r.text, /Inkling 0\.45\.0.*\nAddress: http:\/\/localhost:\d+\nLast backup: \S+Z \(5 hours ago\)/)
    r = await inkling(['doctor', '--json'])
    const j = JSON.parse(r.out) as { schema: number; items: { id: string; state: string; command: string | null }[] }
    const ids = j.items.map((i) => i.id)
    for (const id of ['docker', 'settings', 'version', 'update', 'app', 'account', 'address', 'ports', 'backup', 'backup_passphrase', 'memory']) assert.ok(ids.includes(id), id)
    assert.equal(j.items.find((i) => i.id === 'backup')!.state, 'ok')
    assert.equal((await inkling(['backup'])).code, 0)

    set({ broken: '0.46.0' })
    r = await inkling(['update', '--version', '0.46.0', '--yes'])
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /0\.46\.0 did not start[\s\S]*Go back to 0\.45\.0/)
    assert.match((await inkling(['update', '--version', '0.47.0', '--yes'])).text, /Go back to 0\.45\.0/)
    assert.equal(readFileSync(path.join(dir(), '.previous/info'), 'utf8'), 'version=0.45.0\nset=20261231-030000\n')
    set({ broken: null })
    assert.equal((await inkling(['start'])).code, 0)
    r = await inkling(['update', '--version', '0.47.0', '--yes'])
    assert.equal(r.code, 0, r.text)
    assert.equal(env().INKLING_VERSION, '0.47.0')

    set({ tunnelRefuses: 'anyone could sign up' })
    r = await inkling(['tunnel', 'on', '--address', 'tail1234.ts.net'], { TS_AUTHKEY: 'tskey-auth-SECRET' })
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /anyone could sign up/)
    assert.deepEqual([env().COMPOSE_FILE, env().TS_AUTHKEY], ['compose.yaml:compose.local.yaml', ''])
    assert.ok(!r.text.includes('SECRET') && !calls().includes('SECRET'))

    assert.equal((await inkling(['uninstall', '--data', '--yes'])).code, 1)
    assert.equal(state().volumes.length, 3)
    set({ volumes: [...state().volumes, 'inkling_pgdata'] })
    assert.equal((await inkling(['uninstall', '--data', '--confirm', 'inkling'])).code, 0)
    assert.deepEqual(state().volumes, ['inkling_pgdata'])
    done()
  })
})
