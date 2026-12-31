// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { taskBoardOf } from '@inkling/shared'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'
import { agentBrief } from './agentBrief'

const say = (dict) => (key, vars = {}) => (dict[key] ?? `?${key}`).replace(/\{(\w+)\}/g, (w, k) => vars[k] ?? w)
const fields = (over = {}) => [
  { id: 'status', name: '상태', type: 'select', options: [{ id: 'todo', name: '할 일' }, { id: 'doing', name: '진행 중' }, { id: 'blocked', name: '막힘' }, { id: 'done', name: '완료' }], ...over },
  { id: 'parent', name: '상위 작업', type: 'relation', relation: { targetPageId: 'b', subItems: true } },
  { id: 'taskId', name: 'ID', type: 'uniqueId', uniqueId: { prefix: 'TASK' } },
]
const more = [{ id: 'evidence', name: '완료 근거', type: 'text' }, { id: 'decision', name: '결정', type: 'text' }]
const brief = (dict, f, goal = '1월 인력 배치안 ') => agentBrief(say(dict), { board: taskBoardOf(f, 'b'), fields: f, url: 'https://x.test/w/1/p/b', goal })

test('the text names what this board calls things, and leaves nothing open', () => {
  for (const dict of [ko, en]) {
    const text = brief(dict, [...fields(), ...more])
    assert.doesNotMatch(text, /[{?]\w+[}]?\W?agentBrief|\{\w+\}/)
    for (const s of ['1월 인력 배치안\n', 'https://x.test/w/1/p/b', '상태=진행 중', '상태=할 일', '상위 작업=', '완료 근거', '결정', '상태=막힘', 'as="TASK-n/1"', 'claim_section', 'release_section', 'add_comment(options=']) assert.ok(text.includes(s), s)
    assert.match(text, /\n5\. /)
  }
})

test('an older board has no place for decisions, one that people made perhaps no evidence and no "blocked"', () => {
  const own = fields({ options: [{ id: 'q', name: 'Next' }, { id: 'r', name: 'Shipped' }] })
  const text = brief(en, own, '')
  assert.ok(text.startsWith('Goal:\n'))
  assert.match(text, /상태=Shipped/)
  assert.doesNotMatch(text, /decisions|=\}|=\)|= the value|undefined|\n5\. /)
})

test('a board whose tasks have an order says how it is written and how to find what can start', () => {
  const order = { id: 'after', name: '먼저 할 일', type: 'relation', relation: { targetPageId: 'b', comesAfter: true } }
  assert.doesNotMatch(brief(ko, fields()), /is done/)
  for (const dict of [ko, en]) assert.ok(brief(dict, [...fields(), order]).includes(`filter='"상태" = "할 일" AND "먼저 할 일" is done'`))
})
