import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AI_LEVELS, aiMarksShown, aiRuleWidens, setAiAccessSchema } from '@inkling/shared'
import type { AiLevel, AiRule } from '@inkling/shared'

const rule = (level: AiLevel, format: AiRule['format'] = 'free', headings: AiRule['headings'] = null): AiRule => ({ level, format, headings })

describe('aiRuleWidens (docs/adr/2760-*)', () => {
  it('every pair of levels: only a set that is contained in the old one is not wider', () => {
    const narrower: Record<AiLevel, AiLevel[]> = {
      none: ['none'],
      read: ['none', 'read'],
      append: ['none', 'read', 'append'],
      suggest: ['none', 'read', 'suggest'],
      edit: ['none', 'read', 'append', 'suggest', 'edit'],
    }
    for (const from of AI_LEVELS) for (const to of AI_LEVELS) assert.equal(aiRuleWidens(rule(from), rule(to)), !narrower[from].includes(to), `${from} → ${to}`)
  })

  it('a form is stricter than none, and two forms are never comparable', () => {
    assert.equal(aiRuleWidens(rule('append'), rule('append', 'dated')), false)
    assert.equal(aiRuleWidens(rule('append', 'dated'), rule('append')), true)
    assert.equal(aiRuleWidens(rule('append', 'dated'), rule('append', 'list')), true)
    const a = rule('append', 'template', [{ level: 2, text: 'A' }])
    assert.equal(aiRuleWidens(a, a), false)
    assert.equal(aiRuleWidens(a, rule('append', 'template', [{ level: 2, text: 'B' }])), true)
  })

  it('marks: a page says nothing the divider above it says already', () => {
    const none = { level: 'none' as const, format: 'free' as const }
    const read = { level: 'read' as const, format: 'free' as const }
    const shown = aiMarksShown([
      { id: 'a', ai: none },
      { id: 'b', dividerBefore: true, aiSection: none, ai: none },
      { id: 'c', ai: none },
      { id: 'd', ai: read },
      { id: 'e', dividerBefore: true, ai: none },
    ])
    assert.deepEqual([...shown.keys()], ['a', 'd', 'e'])
  })

  it('the request: a form goes with append only, a template with its form only, nothing else is taken', () => {
    const ok = (v: unknown) => setAiAccessSchema.safeParse(v).success
    assert.ok(ok({ level: 'none' }) && ok({ level: null, target: 'section' }) && ok({ level: 'append', format: 'dated' }))
    assert.ok(!ok({ level: 'read', format: 'dated' }) && !ok({ level: 'append', format: 'template' }) && !ok({ level: 'append', templateId: 'x' }))
    assert.ok(!ok({}) && !ok({ level: 'all' }) && !ok({ level: 'edit', force: true }))
  })
})
