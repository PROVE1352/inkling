import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { arrangeSlashItems, SLASH_KEYS, SLASH_LAYOUT } from './slashLayout'
import { shortcutById } from './shortcuts/registry'
import { en } from '../i18n/en'

const ALL = SLASH_LAYOUT.flatMap((g) => g.keys as readonly string[])
const label = (g: string) => g

describe('slash menu order', () => {
  it('starts with body text, headings 1-3, the lists and the table', () => {
    const out = arrangeSlashItems([...ALL].reverse().map((key) => ({ key })), label)
    assert.deepEqual(
      out.slice(0, 8).map((i) => i.key),
      ['paragraph', 'heading', 'heading_2', 'heading_3', 'bullet_list', 'numbered_list', 'check_list', 'table'],
    )
    assert.deepEqual(out.map((i) => i.key), ALL)
  })

  it('ends with toggle headings, headings 4-6, video and audio', () => {
    const last = SLASH_LAYOUT[SLASH_LAYOUT.length - 1].keys
    assert.deepEqual([...last], ['toggle_heading', 'toggle_heading_2', 'toggle_heading_3', 'heading_4', 'heading_5', 'heading_6', 'video', 'audio'])
  })

  it('an unknown item keeps its group, before the last group, and nothing is lost', () => {
    const items = [
      { key: 'audio', group: 'Media' },
      { group: 'Plugins', title: 'one' },
      { key: 'brand_new', group: 'Others' },
      { group: 'Plugins', title: 'two' },
      { key: 'paragraph', group: 'Basic blocks' },
    ]
    const out = arrangeSlashItems(items, label)
    assert.deepEqual(out.map((i) => i.group), ['slashMenu.basic', 'Plugins', 'Plugins', 'Others', 'slashMenu.more'])
  })

  it('every group is one run, whatever the order of the input', () => {
    const items = [...ALL, 'x', 'y'].map((key, i) => ({ key, group: i % 2 ? 'A' : 'B' })).sort((a, b) => (a.key < b.key ? -1 : 1))
    const runs = arrangeSlashItems(items, label).map((i) => i.group).filter((g, i, all) => g !== all[i - 1])
    assert.equal(new Set(runs).size, runs.length)
  })

  it('while searching, the given order decides; groups stay whole', () => {
    const items = [{ key: 'heading' }, { key: 'table' }, { key: 'video' }, { key: 'paragraph' }, { key: 'link_embed' }]
    assert.deepEqual(
      arrangeSlashItems(items, label, true).map((i) => i.key),
      ['heading', 'table', 'paragraph', 'video', 'link_embed'],
    )
  })

  it('no key twice; every known item has a description; every key label names a real command', () => {
    assert.equal(new Set(ALL).size, ALL.length)
    // table_size writes its own ("3 columns × 4 rows")
    assert.deepEqual(ALL.filter((k) => k !== 'table_size' && !(`slashMenu.sub.${k}` in en)), [])
    for (const [key, k] of Object.entries(SLASH_KEYS)) {
      assert.ok(ALL.includes(key), key)
      if ('command' in k) assert.equal(shortcutById(k.command)?.id, k.command)
    }
  })
})
