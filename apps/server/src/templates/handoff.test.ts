// The built-in handoff template (docs/adr/2872-*) and the line that points agents at it. No database.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { stateToBlocks } from '../md/convert'
import { builtinTemplates, builtinTree, getBuiltinTemplate } from './builtins'

describe('handoff template', () => {
  it('is one document with the seven parts, in the same order in both languages', async () => {
    const heads: Record<'en' | 'ko', string[]> = {
      en: ['What changed', 'Checked, and the result', 'Tried, but did not work, and why', 'Not checked', 'Next step', 'How to undo', 'Sources'],
      ko: ['바꾼 것', '확인한 방법과 결과', '해 봤지만 안 된 것과 이유', '확인 안 한 것', '다음 한 걸음', '되돌리는 법', '원자료 링크'],
    }
    for (const locale of ['en', 'ko'] as const) {
      const t = getBuiltinTemplate('handoff', locale)
      assert.ok(t, locale)
      assert.equal(t.kind, 'doc')
      assert.equal(t.inputs.length, 1)
      const tree = await builtinTree(t)
      const blocks = stateToBlocks(Buffer.from(tree.state!, 'base64')) as { type: string; content?: { text?: string }[] }[]
      assert.deepEqual(
        blocks.filter((b) => b.type === 'heading').map((b) => (b.content ?? []).map((c) => c.text ?? '').join('')),
        heads[locale],
      )
    }
    assert.equal(builtinTemplates('en').filter((t) => t.key === 'handoff').length, 1)
  })

  it('the server instructions name it, and what to do with notes that disagree', async () => {
    process.env.PUBLIC_URL ||= 'https://notes.example.com/'
    process.env.DATABASE_URL ||= 'postgres://nobody:nobody@127.0.0.1:1/none'
    const { SERVER_INSTRUCTIONS } = await import('../mcp')
    assert.match(SERVER_INSTRUCTIONS, /hand over a task, write it up from the built-in template "handoff"/)
    assert.match(SERVER_INSTRUCTIONS, /If two notes disagree, report both with their edit dates/)
  })
})
