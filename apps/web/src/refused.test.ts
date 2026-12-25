// Uploads and imports answer a changed consent or two-step rule like every other request (LIMITS-12):
// the event that brings the screen up was sent only by api(), so a refused upload showed just an error.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { ApiError, api, importFolder, importNotion, importWorkspace, uploadFile } from './api'

const g = globalThis as unknown as { window?: EventTarget; fetch: typeof fetch }
const had = { window: g.window, fetch: g.fetch }
const win = new EventTarget()
g.window = win
after(() => {
  g.window = had.window
  g.fetch = had.fetch
})

const events: string[] = []
for (const e of ['inkling:consent-required', 'inkling:two-factor-required']) win.addEventListener(e, () => events.push(e))
const answer = (status: number, code: string) => {
  g.fetch = async () => new Response(JSON.stringify({ error: { code, message: 'no', workspaceId: 'w' } }), { status, headers: { 'content-type': 'application/json' } })
}
const file = new File(['x'], 'a.png', { type: 'image/png' })

describe('a refused upload brings up the same screen as any refused request', () => {
  const calls: [string, () => Promise<unknown>][] = [
    ['api()', () => api('/api/x')],
    ['uploadFile', () => uploadFile('w', file, 'p')],
    ['importWorkspace', () => importWorkspace('w', file)],
    ['importFolder', () => importFolder('w', [{ path: 'a/b.md', file }])],
    ['importNotion', () => importNotion('w', file)],
  ]
  for (const [name, call] of calls) {
    it(name, async () => {
      for (const [status, code, event] of [
        [403, 'CONSENT_REQUIRED', 'inkling:consent-required'],
        [403, 'TWO_FACTOR_REQUIRED', 'inkling:two-factor-required'],
        [413, 'PAYLOAD_TOO_LARGE', null],
      ] as const) {
        events.length = 0
        answer(status, code)
        await assert.rejects(call(), (e: unknown) => e instanceof ApiError && e.code === code)
        assert.deepEqual(events, event ? [event] : [], code)
      }
    })
  }
})
