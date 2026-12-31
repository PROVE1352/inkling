// A page and everything embedded in it share one connection (docs/adr/0702-*): each document used to open its own,
// and the server takes 40 for each address.
import assert from 'node:assert/strict'
import { after, it } from 'node:test'
import * as Y from 'yjs'

/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as any
let opened = 0
g.location = { protocol: 'http:', host: '127.0.0.1:1' }
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval })
g.document ??= Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: () => null, documentElement: {} })
g.WebSocket = class extends EventTarget {
  static readonly OPEN = 1
  readyState = 0
  binaryType = ''
  constructor() {
    super()
    opened++
  }
  send() {}
  close() {}
}

after(() => setTimeout(() => process.exit(), 100).unref())

it('a page with five embeds opens one connection; the same page twice gets one more, another person their own', async () => {
  const { openCollab } = await import('./collabSocket')
  const open = (name: string, userKey = 'ann') => openCollab({ name, document: new Y.Doc(), userKey })
  const socketOf = (h: ReturnType<typeof open>) => h.provider.configuration.websocketProvider
  const all = ['page', 'embed 1', 'embed 2', 'embed 3', 'embed 4', 'embed 5'].map((n) => open(n))
  await new Promise((r) => setTimeout(r, 50))
  assert.ok(all.every((h) => h.sharedSocket))
  assert.equal(new Set(all.map(socketOf)).size, 1)
  assert.equal(opened, 1)

  const twice = open('embed 1')
  assert.equal(twice.sharedSocket, false)
  const other = open('page', 'ben')
  assert.ok(other.sharedSocket)
  assert.notEqual(socketOf(other), socketOf(all[0]))
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(opened, 3)
  for (const h of [...all, twice, other]) h.release()
})
