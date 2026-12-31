// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The preview of a revert shows the text that goes and comes back, and asks before it takes someone else's text (docs/adr/2936-*).
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { setLocaleChoice } from '../i18n'
import { RevertSummary } from './RevertDialog'

setLocaleChoice('en')

const change = (over) => ({ seq: '1', kind: 'modified', anchor: 'a', headingPath: 'Plan', via: 'Claude', actor: 'Kim', changedAt: '2026-12-25T00:00:00Z', outcome: 'applied', applied: 1, conflicts: [], plainText: 0, texts: [], ...over })
const result = (changes, dryRun = true) => ({
  dryRun,
  pages: [{ pageId: 'p', title: 'Page', changes, written: !dryRun }],
  totals: { pages: 1, changes: changes.length, applied: 1, partial: 0, conflicts: 0, unsupported: 0, noop: 0, leftOut: changes.filter((c) => c.outcome === 'left_out').length },
  truncated: false,
})
const html = (props) => renderToStaticMarkup(createElement(RevertSummary, props))
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

it('shows the words that go and those that come back', () => {
  const h = html({ r: result([change({ texts: [{ now: 'one timword by agent', then: 'one two' }] })]) })
  assert.match(text(h), /Goes away one timword by agent Comes back one two/)
  assert.match(h, /line-through[^>]*>timword by agent</)
  assert.match(text(html({ r: result([change({ texts: [{ now: 'x', then: '' }] })], false) })), /Went away x/)
})

it('a long text folds, and says how much more there is', () => {
  const h = html({ r: result([change({ texts: [{ now: 'a'.repeat(2000), then: '' }] })]) })
  assert.match(text(h), /Show 1,?400 more characters/)
  assert.ok(!h.includes('a'.repeat(700)))
})

it('a change that was left out says why, shows its text and can be ticked; one that was named has the warning only', () => {
  const left = change({ seq: '2', outcome: 'left_out', caution: 'authors', texts: [{ now: 'what Tim typed', then: '' }] })
  const many = html({ r: result([change({}), left]), onTick() {} })
  assert.match(text(many), /1 change\(s\) that may take other people’s text with them were left out/)
  assert.match(text(many), /may include text that a person typed/)
  assert.match(text(many), /what Tim typed/)
  assert.equal(many.match(/type="checkbox"/g).length, 1)
  assert.match(html({ r: result([change({ seq: '2', caution: 'authors' })]), ticked: ['2'], onTick() {} }), /type="checkbox"[^>]*checked/)

  const one = html({ r: result([change({ caution: 'moved' })]) })
  assert.match(text(one), /moved here from another place on the page/)
  assert.ok(!one.includes('type="checkbox"'))
})

it('what stays says why, and "someone changed it" only when someone did', () => {
  const kept = (reason) => text(html({ r: result([change({ outcome: 'conflict', applied: 0, conflicts: [{ wanted: 'old', now: 'new', reason }] })]) }))
  assert.match(kept('in_pieces'), /Kept .*too long to bring back from the history/)
  assert.doesNotMatch(kept('in_pieces'), /Someone changed|later edit/)
  assert.match(kept('overlap'), /Kept .*Someone changed this part after the change/)
})

it('text that was moved and stays has its own reason', () => {
  const kept = text(html({ r: result([change({ outcome: 'partial', conflicts: [{ wanted: '', now: 'Tim wrote this', reason: 'other_half' }] })]) }))
  assert.match(kept, /This text was moved/)
  assert.doesNotMatch(kept, /Someone changed this part/)
})
