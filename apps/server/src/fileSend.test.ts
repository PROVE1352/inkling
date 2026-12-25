import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

process.env.DATABASE_URL ||= 'postgres://unused:unused@127.0.0.1:1/unused'

describe('byte ranges of file downloads (docs/adr/2800-*)', async () => {
  const { parseRange } = await import('./fileSend')
  const cases: [string | undefined, number, ReturnType<typeof parseRange>][] = [
    [undefined, 10, null],
    ['bytes=0-3', 10, { start: 0, end: 3 }],
    ['bytes=4-', 10, { start: 4, end: 9 }],
    ['bytes=4-400', 10, { start: 4, end: 9 }],
    ['bytes=9-9', 10, { start: 9, end: 9 }],
    ['bytes=-3', 10, { start: 7, end: 9 }],
    ['bytes=-300', 10, { start: 0, end: 9 }],
    ['Bytes=0-0', 10, { start: 0, end: 0 }],
    ['bytes=10-', 10, 'unsatisfiable'],
    ['bytes=10-20', 10, 'unsatisfiable'],
    ['bytes=-0', 10, 'unsatisfiable'],
    ['bytes=0-', 0, 'unsatisfiable'],
    ['bytes=99999999999999999999-', 10, 'unsatisfiable'],
    // not a range we answer: the whole file
    ['bytes=5-3', 10, null],
    ['bytes=-', 10, null],
    ['bytes=0-1,4-5', 10, null],
    ['items=0-1', 10, null],
    ['bytes=a-b', 10, null],
    ['bytes=0--5', 10, null],
  ]
  for (const [header, size, want] of cases) {
    it(`${header ?? 'no header'} of ${size}`, () => assert.deepEqual(parseRange(header, size), want))
  }
})
