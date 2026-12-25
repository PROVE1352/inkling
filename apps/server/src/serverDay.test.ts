// The day of "today" and of a timestamp in the server's zone and in a given one (docs/adr/2740-*).
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { chartAggregateSchema, collectionKeys, dayInZone, localDay } from '@inkling/shared'
import { dayStartIso, queryDay, serverToday } from './serverDay'

const TZ = process.env.TZ
const inZone = <T,>(zone: string, run: () => T): T => {
  process.env.TZ = zone
  try {
    return run()
  } finally {
    if (TZ === undefined) delete process.env.TZ
    else process.env.TZ = TZ
  }
}

describe('server day (docs/adr/2740-*)', () => {
  after(() => {
    if (TZ === undefined) delete process.env.TZ
    else process.env.TZ = TZ
  })

  it('Korea between midnight and nine: today is the day on the wall, not the UTC one', () => {
    for (const [at, seoul, utc] of [
      ['2026-01-01T14:59:59.999Z', '2026-01-01', '2026-01-01'],
      ['2026-01-01T15:00:00.000Z', '2026-01-02', '2026-01-01'],
      ['2026-01-01T23:00:00.000Z', '2026-01-02', '2026-01-01'],
      ['2026-01-02T00:00:00.000Z', '2026-01-02', '2026-01-02'],
    ]) {
      assert.equal(inZone('Asia/Seoul', () => serverToday(new Date(at))), seoul, at)
      assert.equal(inZone('UTC', () => serverToday(new Date(at))), utc, at)
    }
  })

  it('a query keeps the day and offset it came with; the rest is the server’s', () => {
    const now = new Date('2026-01-01T23:00:00.000Z')
    inZone('Asia/Seoul', () => {
      assert.deepEqual(queryDay({}, now), { today: '2026-01-02', tz: 540 })
      assert.deepEqual(queryDay({ today: '2026-01-01', tzOffsetMinutes: -300 }, now), { today: '2026-01-01', tz: -300 })
      assert.deepEqual(queryDay({ today: '2025-06-01' }, now), { today: '2025-06-01', tz: 540 })
      assert.deepEqual(queryDay({ tzOffsetMinutes: -300 }, now), { today: '2026-01-01', tz: -300 }, 'the offset decides the day')
    })
    inZone('UTC', () => assert.deepEqual(queryDay({}, now), { today: '2026-01-01', tz: 0 }, 'without TZ: as before'))
    inZone('America/New_York', () => {
      assert.deepEqual(queryDay({}, new Date('2026-07-01T03:30:00Z')), { today: '2026-06-30', tz: -240 })
      assert.deepEqual(queryDay({}, new Date('2026-12-01T04:30:00Z')), { today: '2026-11-30', tz: -300 })
    })
  })

  it('a day starts at its own offset: daylight saving days are 23 and 25 hours long', () => {
    inZone('America/New_York', () => {
      assert.equal(dayStartIso('2026-03-08'), '2026-03-08T05:00:00.000Z')
      assert.equal(dayStartIso('2026-03-08', 1), '2026-03-09T04:00:00.000Z')
      assert.equal(dayStartIso('2026-11-01'), '2026-11-01T04:00:00.000Z')
      assert.equal(dayStartIso('2026-11-01', 1), '2026-11-02T05:00:00.000Z')
      assert.equal(dayStartIso('2026-12-31', 1), '2027-01-01T05:00:00.000Z')
    })
    // clocks went from 00:00 to 01:00: the day has no midnight
    inZone('America/Sao_Paulo', () => {
      assert.equal(dayStartIso('2018-11-04'), '2018-11-04T03:00:00.000Z')
      assert.equal(localDay(dayStartIso('2018-11-04')), '2018-11-04')
      assert.equal(localDay(new Date(Date.parse(dayStartIso('2018-11-04')) - 1).toISOString()), '2018-11-03')
    })
    inZone('Asia/Seoul', () => {
      assert.equal(dayStartIso('2026-01-02'), '2026-01-01T15:00:00.000Z')
      assert.equal(dayStartIso('0000-01-01'), '0000-01-01T00:00:00.000Z', 'never a sign in front')
    })
    inZone('America/New_York', () => assert.equal(dayStartIso('9999-12-31', 1), '9999-12-31T23:59:59.999Z'))
  })

  it('the day of a timestamp in a zone; an unknown zone falls back to the one it runs in', () => {
    const at = '2026-11-01T04:30:00.000Z'
    assert.equal(dayInZone('Asia/Seoul')(at), '2026-11-01')
    assert.equal(dayInZone('America/New_York')(at), '2026-11-01')
    assert.equal(dayInZone('America/Los_Angeles')(at), '2026-10-31')
    inZone('Asia/Seoul', () => {
      assert.equal(localDay('2026-01-01T15:00:00.000Z'), '2026-01-02')
      assert.equal(dayInZone('Not/AZone')('2026-01-01T15:00:00.000Z'), '2026-01-02')
      assert.equal(dayInZone(undefined)('2026-01-01T15:00:00.000Z'), '2026-01-02')
    })
    assert.equal(localDay('not a date at all'), 'not a date')
  })

  it('a chart groups created time by that day, and takes the viewer’s zone', () => {
    const field = { id: 'ct', name: 'Created', type: 'createdTime' as const }
    const names = { memberName: () => undefined, refTitle: () => undefined }
    const key = (dayOf?: (iso: string) => string) => collectionKeys(field, '2026-01-31T15:30:00.000Z', '', 'month', { ...names, ...(dayOf ? { dayOf } : {}) })[0].key
    assert.equal(key(dayInZone('Asia/Seoul')), '2026-02')
    assert.equal(key(dayInZone('UTC')), '2026-01')
    assert.equal(inZone('Asia/Seoul', () => key()), '2026-02')
    // a date property is a day already: no zone moves it
    assert.equal(collectionKeys({ id: 'd', name: 'Due', type: 'date' }, '2026-01-31', '', undefined, { ...names, dayOf: dayInZone('America/New_York') })[0].key, '2026-01-31')
    const base = { source: { type: 'collection', collectionId: '6f1c2a10-1111-4c3b-9a55-0123456789ab' }, groupBy: { field: 'ct' } }
    assert.ok(chartAggregateSchema.safeParse(base).success, 'the zone is optional')
    assert.ok(chartAggregateSchema.safeParse({ ...base, tz: 'Asia/Seoul' }).success)
  })
})
