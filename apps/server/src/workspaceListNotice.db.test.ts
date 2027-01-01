// Who is told that their list of workspaces changed (docs/adr/3232-*): each person whose list it is, after the change, and nobody else.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/workspaceListNotice.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] {t:"workspaces"}', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  const [ann, bob, cat] = [await h.makeUser('ann'), await h.makeUser('bob'), await h.makeUser('cat')]

  const call = async (u: U, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, code = 200) => {
    const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
    assert.equal(r.statusCode, code, `${method} ${url} ${r.body}`)
    return r.body ? r.json() : null
  }
  /** What the open windows of all three hear while `fn` runs: names of people, with the kind for what is not the list. */
  const heard = async (fn: () => Promise<unknown>): Promise<string[]> => {
    const got: string[] = []
    const docs = collab.hocuspocus.documents
    const people = { ann, bob, cat }
    for (const [name, u] of Object.entries(people))
      docs.set(`inbox:${u.id}`, {
        broadcastStateless: (s: string) => {
          const { t, ...rest } = JSON.parse(s)
          if (t === 'workspaces') assert.deepEqual(rest, {})
          if (t === 'workspaces' || t === 'notifications') got.push(t === 'workspaces' ? name : `${name} ${t}`)
        },
        getConnections: () => [],
      } as never)
    try {
      await fn()
    } finally {
      for (const u of Object.values(people)) docs.delete(`inbox:${u.id}`)
    }
    return got.sort()
  }

  let ws = ''
  it('made, joined, renamed, left, given away, deleted, restored', async () => {
    let code = ''
    assert.deepEqual(
      await heard(async () => {
        const w = (await call(ann, 'POST', '/workspaces', { name: 'New' })).workspace
        ws = w.id
        code = w.inviteCode
        // it is on the list by the time the notice is out
        assert.ok((await call(ann, 'GET', '/workspaces')).workspaces.some((x: { id: string }) => x.id === ws))
      }),
      ['ann'],
    )
    assert.deepEqual(await heard(() => call(bob, 'POST', '/workspaces/join', { inviteCode: code })), ['bob'])
    assert.deepEqual(await heard(() => call(bob, 'POST', '/workspaces/join', { inviteCode: code })), [], 'a member already')
    assert.deepEqual(await heard(() => call(cat, 'POST', '/workspaces/join', { inviteCode: 'NOSUCHCODE' }, 404)), [])
    assert.deepEqual(await heard(() => call(ann, 'PATCH', `/workspaces/${ws}`, { name: 'Renamed', icon: null })), ['ann', 'bob'])
    assert.deepEqual(await heard(() => call(ann, 'PATCH', `/workspaces/${ws}`, { name: 'Renamed' })), [], 'the same name')
    assert.deepEqual(await heard(() => call(bob, 'PATCH', `/workspaces/${ws}`, { name: 'No' }, 403)), [])
    assert.deepEqual(await heard(() => call(ann, 'PATCH', `/workspaces/${ws}/members/${bob.id}`, { role: 'admin' })), ['bob'])
    assert.deepEqual(await heard(() => call(ann, 'POST', `/workspaces/${ws}/transfer`, { userId: bob.id })), ['ann', 'bob notifications'])
    assert.deepEqual(await heard(() => call(bob, 'DELETE', `/workspaces/${ws}`, { name: 'Renamed' }, 204)), ['ann notifications', 'bob notifications'])
    assert.deepEqual(await heard(() => call(bob, 'POST', `/workspaces/${ws}/restore`, {})), ['ann notifications', 'bob notifications'])
    assert.deepEqual(await heard(() => call(ann, 'DELETE', `/workspaces/${ws}/members/${ann.id}`, undefined, 204)), ['ann'])
  })

  it('the own arrangement: only the person whose it is', async () => {
    const g = (await call(bob, 'GET', '/me/workspace-groups')).groups
    assert.deepEqual(g, [])
    let id = ''
    assert.deepEqual(await heard(async () => (id = (await call(bob, 'POST', '/me/workspace-groups', { name: 'Work' })).group.id)), ['bob'])
    const own = async (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object, code = 200) =>
      assert.deepEqual(await heard(() => call(bob, method, url, payload, code)), ['bob'], `${method} ${url}`)
    await own('PATCH', `/me/workspaces/${ws}/listing`, { groupId: id })
    await own('PATCH', `/me/workspace-groups/${id}`, { name: 'Works' })
    await own('PUT', '/me/workspace-order', { groupId: id, ids: [ws] }, 204)
    await own('PUT', '/me/workspace-groups/order', { ids: [id] })
    await own('POST', `/me/workspace-groups/${id}/archive`, { archived: true })
    await own('DELETE', `/me/workspace-groups/${id}`, undefined, 204)
    assert.deepEqual(await heard(() => call(ann, 'PATCH', `/me/workspace-groups/${id}`, { name: 'x' }, 404)), [], 'refused: nothing changed')
  })
})
