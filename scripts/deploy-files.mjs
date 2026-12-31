#!/usr/bin/env node
// deploy/files.sha256: the files a server needs from this repository, with their checksums. The one-line
// installer and `inkling update` download exactly these from the tag of a release (docs/adr/3201-*).
//
//   node scripts/deploy-files.mjs           checks the list (exit 1 when it is out of date)
//   node scripts/deploy-files.mjs --write   writes it; run this after changing any of these files
//
// apps/server/src/install.test.ts runs the same check, so a release with a stale list does not pass CI.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LIST = 'deploy/files.sha256'

/** Everything compose.yaml and its overlays mount, and the scripts people run. */
export const FILES = [
  '.env.example',
  'LICENSE',
  'compose.local.yaml',
  'compose.yaml',
  'deploy/Caddyfile',
  'deploy/backup.sh',
  'deploy/backup/backup-loop.sh',
  'deploy/backup/backup-run.sh',
  'deploy/backup/json.pl',
  'deploy/backup/lib.sh',
  'deploy/backup/remote-sync.sh',
  'deploy/backup/restore-helper.sh',
  'deploy/backup/restore-test.sh',
  'deploy/cli-token.sh',
  'deploy/compose.backup-rclone.yaml',
  'deploy/compose.caddy.yaml',
  'deploy/compose.tunnel-cloudflare.yaml',
  'deploy/compose.tunnel.yaml',
  'deploy/inkling.ps1',
  'deploy/inkling.sh',
  'deploy/install.ps1',
  'deploy/install.sh',
  'deploy/reset-password.sh',
  'deploy/restore.sh',
  'deploy/signup-key.sh',
  'deploy/tunnel/serve.json',
]

/** Line ends as in the repository (.gitattributes), also from a checkout on Windows. */
export function listText() {
  return FILES.map((f) => {
    const body = readFileSync(path.join(root, f), 'latin1').replace(/\r\n/g, '\n')
    return `${createHash('sha256').update(body, 'latin1').digest('hex')}  ${f}\n`
  }).join('')
}

export const listIsCurrent = () => readFileSync(path.join(root, LIST), 'utf8').replace(/\r\n/g, '\n') === listText()

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) {
    writeFileSync(path.join(root, LIST), listText())
    console.log(`wrote ${LIST} (${FILES.length} files)`)
  } else if (!listIsCurrent()) {
    console.error(`${LIST} is out of date: node scripts/deploy-files.mjs --write`)
    process.exit(1)
  }
}
