import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  consumePanelSection,
  openPanelSection,
  panelSectionShown,
  parsePanelSections,
  requestPanelSection,
  type PanelSection,
} from './panelSections'

const none: ReadonlySet<PanelSection> = new Set()

test('the fold starts closed; outline, comments and properties start open', () => {
  const s = parsePanelSections(null)
  assert.deepEqual([s.outline, s.comments, s.props, s.more], [true, true, true, false])
})

test('state saved before the fold existed is kept, and the fold is closed', () => {
  const s = parsePanelSections('{"outline":false,"comments":true,"unlinked":true,"backlinks":false}')
  assert.deepEqual([s.outline, s.comments, s.unlinked, s.backlinks, s.more], [false, true, true, false, false])
})

test('broken or foreign saved state falls back to the defaults', () => {
  const def = parsePanelSections(null)
  for (const raw of ['{', '"x"', 'null', '[]', '{"outline":"no","other":true}']) assert.deepEqual(parsePanelSections(raw), def)
})

test('opening a section inside the fold opens the fold too', () => {
  const s = { ...parsePanelSections(null), history: false }
  const next = openPanelSection(s, 'history')
  assert.deepEqual([next.history, next.more], [true, true])
  assert.equal(openPanelSection(next, 'history'), next)
  // remembered open, but behind the closed fold
  assert.equal(openPanelSection(s, 'backlinks').more, true)
})

test('opening a section outside the fold leaves the fold alone', () => {
  const s = { ...parsePanelSections(null), comments: false }
  const next = openPanelSection(s, 'comments')
  assert.deepEqual([next.comments, next.more], [true, false])
})

test('an empty section stays closed until it is opened on this page', () => {
  const s = parsePanelSections(null)
  assert.equal(panelSectionShown(s, 'aliases', false, none), true)
  assert.equal(panelSectionShown(s, 'aliases', true, none), false)
  assert.equal(panelSectionShown(s, 'aliases', true, new Set<PanelSection>(['aliases'])), true)
  // closed by the reader: closed with or without content
  assert.equal(panelSectionShown({ ...s, aliases: false }, 'aliases', false, none), false)
})

test('a request waits for the panel and is taken once', () => {
  const g = globalThis as { window?: unknown }
  const had = g.window
  let events = 0
  g.window = { dispatchEvent: () => void events++ }
  try {
    requestPanelSection('comments')
    assert.equal(events, 1)
    assert.equal(consumePanelSection(), 'comments')
    assert.equal(consumePanelSection(), null)
  } finally {
    g.window = had
  }
})
