// server.json, the entry for the official MCP Registry (registry.modelcontextprotocol.io). A published
// version cannot be changed there, so it has to name the release it is published with, and the image
// label has to carry the same name.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const read = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8')

describe('server.json', () => {
  const manifest = JSON.parse(read('server.json')) as Record<string, unknown>

  it('has the version of this release', () => {
    const pkg = JSON.parse(read('apps/server/package.json')) as { version: string }
    assert.equal(manifest.version, pkg.version, 'raise "version" in server.json together with the package.json files')
  })

  it('has the name the image is labelled with', () => {
    const label = /^LABEL io\.modelcontextprotocol\.server\.name="([^"]+)"/m.exec(read('Dockerfile'))?.[1]
    assert.equal(manifest.name, label)
  })

  it('stays within the limits of the registry schema', () => {
    for (const key of ['title', 'description']) {
      const text = manifest[key]
      assert.ok(typeof text === 'string' && text.length >= 1 && text.length <= 100, `${key} is 1 to 100 characters`)
    }
    // Everyone runs their own server: there is no address or single image to connect to, so the entry
    // points at the setup guide instead of listing `remotes` or `packages`.
    assert.match(String(manifest.websiteUrl), /^https:\/\//)
  })
})
