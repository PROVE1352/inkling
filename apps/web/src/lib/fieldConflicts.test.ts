import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { CollectionField } from '@inkling/shared'
import { ApiError, saveFields } from '../api'
import { setLocaleChoice } from '../i18n'
import { applyGridPaste } from './collectionPaste'
import { fieldConflicts, rebase } from './fieldConflicts'

const text = (id: string, name = id): CollectionField => ({ id, name, type: 'text' })
const realFetch = globalThis.fetch
type Call = { url: string; body: { fields?: CollectionField[]; baseFields?: CollectionField[] } }

/** Answers every request with `answer(call)`; the calls are collected. */
function fakeFetch(answer: (c: Call) => [number, unknown]): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const c = { url, body: JSON.parse(String(init?.body ?? '{}')) as Call['body'] }
    calls.push(c)
    const [status, body] = answer(c)
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return calls
}

describe('saving a property list others may be editing (docs/adr/2720-*)', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  it('sends the list the edit started from; a new database is replaced as a whole', async () => {
    const calls = fakeFetch((c) => [200, { collection: { fields: c.body.fields } }])
    await saveFields('p', [text('a', 'A')], [text('a')])
    await saveFields('p', [text('a')])
    assert.deepEqual(calls.map((c) => c.body), [{ fields: [text('a', 'A')], baseFields: [text('a')] }, { fields: [text('a')] }])
  })

  it('a paste that needs a new option sends the list it started from', async () => {
    const calls = fakeFetch((c) => [200, c.url.endsWith('/fields') ? { collection: { fields: c.body.fields } } : { rows: [] }])
    const status: CollectionField = { id: 's', name: 'Status', type: 'select', options: [] }
    await applyGridPaste({ pageId: 'p', fields: [status], cols: [status], rows: [], grid: [['T', 'New']], anchorRow: 0, anchorCol: 0 })
    const put = calls.find((c) => c.url.endsWith('/collection/fields'))!
    assert.deepEqual(put.body.baseFields, [status])
    assert.deepEqual(put.body.fields![0].options!.map((o) => o.name), ['New'])
  })

  it('a conflict names the properties, in the language of the app; other failures are none', async () => {
    const conflicts = [{ id: 'a', name: 'Memo', current: text('a', 'Memo') }]
    fakeFetch(() => [409, { error: { code: 'FIELDS_CONFLICT', message: 'Someone else changed the same property', conflicts } }])
    setLocaleChoice('ko')
    const err = await saveFields('p', [], []).then(() => null, (e: unknown) => e)
    setLocaleChoice('en')
    assert.ok(err instanceof ApiError)
    assert.deepEqual(fieldConflicts(err), conflicts)
    assert.match(err.message, /다른 사람/)
    assert.equal(fieldConflicts(new ApiError(409, 'FIELDS_CHANGED', 'x')), null)
    assert.equal(fieldConflicts(new TypeError('offline')), null)
    assert.equal(fieldConflicts(null), null)
  })

  it('keeping mine: the stored version of the conflicting properties becomes the base, nothing else', () => {
    const base = [text('a'), text('b'), text('c')]
    assert.deepEqual(rebase(base, [{ id: 'b', name: 'B2', current: text('b', 'B2') }]), [text('a'), text('b', 'B2'), text('c')])
    assert.deepEqual(rebase(base, [{ id: 'b', name: 'b', current: null }]), [text('a'), text('c')])
    assert.deepEqual(rebase(base, [{ id: 'n', name: 'n', current: text('n') }]), [...base, text('n')])
  })
})
