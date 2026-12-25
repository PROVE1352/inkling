import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findTitles, mentionKey, outermost, rawTitleRuns, titleDictionary, wordForms } from './titleMentions'

const found = (text: string, titles: string[]) => [...outermost(findTitles(text, titleDictionary(titles.map(mentionKey).filter((k): k is string => !!k)))).keys()]

describe('title mentions (docs/adr/2631-*)', () => {
  it('titles that count: long enough, not a date, not a number', () => {
    assert.equal(mentionKey('Step A: Lantern'), 'step a lantern')
    assert.equal(mentionKey('소금창고'), '소금창고')
    for (const t of ['Deck', '회의록', '2026-12-24', '12월 24일 목요일', 'Dec 24, 2026', 'Week 51', '3주차 회의', '', '— ! —', 'one two three four five six seven eight nine']) {
      assert.equal(mentionKey(t), null, t)
    }
  })
  it('whole words only, punctuation and case aside', () => {
    assert.deepEqual(found('see the TIN rooster, please', ['Tin Rooster']), ['tin rooster'])
    assert.deepEqual(found('step A - lantern', ['Step A: Lantern']), ['step a lantern'])
    assert.deepEqual(found('Sundews grow here', ['Sundew']), [])
    assert.deepEqual(found('소금창고지기를 만났다', ['소금창고']), [])
  })
  it('a Korean particle may follow, also after a Latin word', () => {
    for (const t of ['소금창고에서 만나자', '소금창고에서는 안 된다', '소금창고를 연다']) assert.deepEqual(found(t, ['소금창고']), ['소금창고'], t)
    assert.deepEqual(found('Orchid에서 정했다', ['Orchid']), ['orchid'])
    assert.deepEqual(found('Orchid파', ['Orchid']), [])
    assert.deepEqual(wordForms('창고을'), ['창고을'], '을 does not fit a vowel')
  })
  it('a title inside a longer one counts only when it also stands alone', () => {
    const titles = ['Deploy', 'Deploy runbook']
    assert.deepEqual(found('Read the deploy runbook.', titles), ['deploy runbook'])
    assert.deepEqual(found('Deploy with the deploy runbook.', titles).sort(), ['deploy', 'deploy runbook'])
  })
  it('runs of a sentence hold the title as written, without particle or with the punctuation after it', () => {
    const runs = rawTitleRuns('조명은 한결전기 답변대로, see Budget (old) first')
    for (const t of ['한결전기', 'budget (old)', 'budget (old) first']) assert.ok(runs.includes(t), t)
    assert.ok(rawTitleRuns('소금창고에서').includes('소금창고'))
    assert.ok(rawTitleRuns('word '.repeat(5000)).length <= 600, 'bounded')
  })
})
