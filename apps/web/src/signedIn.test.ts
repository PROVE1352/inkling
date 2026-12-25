// Signing in empties what this tab cached (docs/adr/2661-*): the last session may have been another
// person's (it can run out without a logout), and a list that is only marked old would still be shown
// until it was read again, and for good when that read is refused.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import type { UserDTO } from '@inkling/shared'
import { qk, signedIn } from './api'

const B = { id: 'u2', name: 'B' } as UserDTO

describe('signedIn', () => {
  it("nothing of the last person's stays: lists no screen shows are gone, the new person is known", () => {
    const qc = new QueryClient()
    qc.setQueryData(qk.me, { id: 'u1', name: 'A' })
    qc.setQueryData(qk.authMode, { mode: 'x' })
    const lists = [qk.workspaces, qk.pages('w1'), qk.members('w1'), ['sharedList', 'w1']]
    for (const key of lists) qc.setQueryData(key, [{ title: "A's private page" }])
    signedIn(qc, B)
    for (const key of lists) assert.equal(qc.getQueryData(key), undefined, String(key))
    assert.equal(qc.getQueryData<UserDTO>(qk.me)?.id, 'u2')
    assert.deepEqual(qc.getQueryData(qk.authMode), { mode: 'x' })
    qc.clear()
  })

  it('a list on the screen is emptied at once and stays empty when the new person may not read it', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(qk.pages('w1'), [{ title: "A's private page" }])
    let asked = 0
    const o = new QueryObserver(qc, {
      queryKey: qk.pages('w1'),
      staleTime: 60_000,
      queryFn: () => {
        asked++
        return Promise.reject(new Error('404'))
      },
    })
    const seen: unknown[] = []
    const stop = o.subscribe((r) => void seen.push(r.data))
    assert.ok(o.getCurrentResult().data)
    signedIn(qc, B)
    assert.equal(o.getCurrentResult().data, undefined)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(asked, 1)
    assert.equal(o.getCurrentResult().data, undefined)
    assert.equal(seen.at(-1), undefined)
    stop()
    qc.clear()
  })
})
