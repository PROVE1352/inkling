import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countText } from './wordCount'

test('counts words by spaces and characters without line breaks', () => {
  assert.deepEqual(countText('회의 기록\n다음 주 할 일'), { words: 6, chars: 13 })
  assert.deepEqual(countText('one  two\n\nthree'), { words: 3, chars: 13 })
})

test('an empty page has none', () => {
  assert.deepEqual(countText(''), { words: 0, chars: 0 })
  assert.deepEqual(countText('\n\n'), { words: 0, chars: 0 })
})
