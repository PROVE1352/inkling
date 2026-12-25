import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AiRule } from '@inkling/shared'
import { assertAiFormatMarkdown, namesDate } from './aiFormat'

const rule = (format: AiRule['format'], headings: AiRule['headings'] = null): AiRule => ({ level: 'append', format, headings })
const fits = async (r: AiRule, md: string, title?: string) => {
  try {
    await assertAiFormatMarkdown(r, md, title)
    return true
  } catch (err) {
    assert.equal((err as { code?: string }).code, 'AI_FORMAT')
    return false
  }
}

describe('forms of what AI connections may add (docs/adr/2762-*)', () => {
  it('namesDate: dates that exist, in the ways people write them', () => {
    for (const s of ['2026-12-25', '2026.12.25 stand-up', 'Log 2026/1/5', '2026년 12월 25일']) assert.ok(namesDate(s), s)
    for (const s of ['', 'today', '2026-13-01', '2026-02-30', '12-25', '12026-12-25', '2026-12-251']) assert.ok(!namesDate(s), s)
  })

  it('dated: starts with a heading that names a date; a page has it in the title', async () => {
    const r = rule('dated')
    assert.ok(await fits(r, '## 2026-12-25\n\ntext\n\n## More\n\nx'))
    assert.ok(!(await fits(r, '2026-12-25\n\ntext')))
    assert.ok(!(await fits(r, 'text\n\n## 2026-12-25')))
    assert.ok(!(await fits(r, '')))
    assert.ok(await fits(r, 'anything', '2026-12-25 Stand-up'))
    assert.ok(!(await fits(r, '## 2026-12-25', 'Stand-up')))
  })

  it('list: list items only, nested ones too', async () => {
    const r = rule('list')
    assert.ok(await fits(r, '- a\n  - b\n- [ ] c\n\n1. d'))
    assert.ok(!(await fits(r, 'intro\n\n- a')))
    assert.ok(!(await fits(r, '- a\n\n# H')))
    assert.ok(!(await fits(r, '```\n- a\n```')))
    assert.ok(!(await fits(r, '')))
  })

  it('template: the same headings in the same order, text under them is free', async () => {
    const r = rule('template', [{ level: 2, text: 'Agenda' }, { level: 2, text: 'Decisions' }])
    assert.ok(await fits(r, '## Agenda\n\na\n\n- b\n\n## Decisions'))
    assert.ok(!(await fits(r, '## Decisions\n\n## Agenda')))
    assert.ok(!(await fits(r, '## Agenda\n\n## Extra\n\n## Decisions')))
    assert.ok(!(await fits(r, 'before\n\n## Agenda\n\n## Decisions')))
    assert.ok(!(await fits(r, '# Agenda\n\n## Decisions')))
    assert.ok(!(await fits(rule('template', []), '## A')))
  })

  it('other levels have no form', async () => {
    assert.ok(await fits({ level: 'edit', format: 'free', headings: null }, 'x'))
    assert.ok(await fits(rule('free'), 'x'))
  })
})
