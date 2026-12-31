// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/settingsPlaces.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'
import { groupWorkspaceParts, settingsPlaces, visibleWorkspaceTabs } from './settingsPlaces'

const none = new Set()
const can = (over = {}) => ({ manage: false, editSettings: false, addMembers: true, inviteLink: false, export: true, publish: false, ...over })
const ids = (ws, off = none) => visibleWorkspaceTabs(ws, off).map((x) => x.id)

describe('settings found by name', () => {
  it('a member is not told about the parts of owners and admins', () => {
    assert.deepEqual(ids({ role: 'member', can: can() }), ['general', 'members', 'files', 'review', 'danger'])
    assert.deepEqual(ids({ role: 'admin', can: can({ manage: true }) }), ['general', 'members', 'files', 'sharing', 'agents', 'audit', 'review', 'large', 'danger'])
    assert.equal(ids({ role: 'owner' }).length, 11)
  })

  it('a guest has only the own settings', () => {
    const places = settingsPlaces({ id: 'w', role: 'guest', can: can({ manage: true }) }, none)
    assert.ok(places.length > 0)
    assert.deepEqual(places.filter((p) => p.to.includes('workspace-settings')), [])
  })

  it('what the server turned off is not offered', () => {
    const shown = ids({ role: 'owner' }, new Set(['webhooks', 'slack', 'public-links']))
    for (const id of ['webhooks', 'slack', 'sharing']) assert.ok(!shown.includes(id), id)
  })

  it('the list starts with what people come for, and no part is lost', () => {
    const visible = visibleWorkspaceTabs({ role: 'owner' }, none)
    const groups = groupWorkspaceParts(visible)
    assert.deepEqual(groups.map((g) => [g.id, g.parts.map((p) => p.id)]), [
      ['main', ['general', 'members', 'agents', 'sharing', 'files']],
      ['manage', ['audit', 'review', 'large']],
      ['connect', ['webhooks', 'slack']],
    ])
    assert.deepEqual(new Set([...groups.flatMap((g) => g.parts.map((p) => p.id)), 'danger']), new Set(visible.map((v) => v.id)))
    for (const g of groups) for (const dict of [en, ko]) assert.ok(!g.label || dict[g.label], g.id)
  })

  it('a member sees four parts in one list, without a group of one', () => {
    const groups = groupWorkspaceParts(visibleWorkspaceTabs({ role: 'member', can: can() }, none))
    assert.deepEqual(groups.map((g) => g.parts.map((p) => p.id)), [['general', 'members', 'files', 'review']])
  })

  it('every part has a name in both languages and its own address', () => {
    const places = settingsPlaces({ id: 'w', role: 'owner' }, none)
    for (const p of places) for (const dict of [en, ko]) assert.ok(dict[p.label] && dict[p.group], p.id)
    assert.equal(new Set(places.map((p) => p.to)).size, places.length)
    assert.ok(places.some((p) => p.to === '/w/w/workspace-settings?tab=files'))
    assert.ok(places.some((p) => p.to === '/w/w/settings#shortcuts'))
  })
})
