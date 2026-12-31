import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { BasisDTO } from '@inkling/shared'
import { oneEach } from './rowSources'

const s = (id: string, changedAt?: string | null, section: string | null = null): BasisDTO['sources'][number] => ({ id, workspaceId: 'w', title: id, section, changed: changedAt !== undefined, changedAt: changedAt ?? null, changedIn: [] })

it('a page named twice is one line, with its newest change, and changed pages come first (docs/adr/3162-*)', () => {
  const got = oneEach([s('same'), s('a', '2026-12-27T05:00:00Z'), s('a', undefined, 'x'), s('a', '2026-12-27T06:00:00Z', 'y'), s('b', null)])
  assert.deepEqual(got.map((x) => [x.id, x.changed, x.changedAt]), [['a', true, '2026-12-27T06:00:00Z'], ['b', true, null], ['same', false, null]])
  assert.deepEqual(oneEach([]), [])
})
