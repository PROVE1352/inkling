// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/secretText.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isEnvFile, looksSecret } from './secretText'

const x = (n) => 'a1B2'.repeat(Math.ceil(n / 4)).slice(0, n)

describe('text that looks like keys', () => {
  it('several KEY=value lines, or one known kind of key', () => {
    assert.ok(looksSecret('DB_URL=postgres://x\nexport API_KEY=abc\n'))
    assert.ok(looksSecret('# local\n\nPORT=3000\nSECRET = "x"'))
    for (const k of [`sk-ant-${x(40)}`, `ghp_${x(36)}`, `AKIA${'A1'.repeat(8)}`, `xoxb-${x(20)}`, '-----BEGIN OPENSSH PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----'])
      assert.ok(looksSecret(`the key is ${k} here`), k.slice(0, 8))
  })
  it('not ordinary writing, formulas or one setting', () => {
    for (const s of ['', 'PORT=3000', 'x = 1\ny = 2', 'a=b\nc=d', 'E = mc²\nF = ma', 'Use sk-learn for this', '| A=1 | B=2 |', 'TODO: write\nDONE: read'])
      assert.ok(!looksSecret(s), s)
  })
  it('.env files by name', () => {
    for (const n of ['.env', '.env.local', 'prod.env', '.ENV', 'a/.env.production']) assert.ok(isEnvFile(n), n)
    for (const n of ['env.md', 'environment.txt', '.envelope', 'my.env.md.txt']) assert.ok(!isEnvFile(n), n)
  })
})
