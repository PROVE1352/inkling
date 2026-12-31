// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { previewVar } from './templateVars'

const words = { author: '내 이름', date: '날짜', title: '제목', workspace: '워크스페이스' }
const at = (token, day = new Date(2026, 11, 30, 9, 5)) => previewVar(token, day, 'ko', words)

test('a variable of a template reads as what it becomes', () => {
  assert.equal(at('{{date}}'), '2026-12-30')
  assert.equal(at('{{date:YYYY년 M월 D일}}'), '2026년 12월 30일')
  assert.equal(at('{{weekday}}'), '수요일')
  assert.equal(previewVar('{{date:dddd, MMMM D}}', new Date(2026, 11, 30), 'en', words), 'Wednesday, December 30')
  assert.equal(at('{{time}}'), '09:05')
  assert.equal(at('{{author}}'), '내 이름')
  assert.equal(at('{{cursor}}'), '')
  assert.equal(at('{{input:목표일|미정}}'), '목표일')
})

test('weeks are ISO weeks, with the year they belong to', () => {
  assert.equal(at('{{date:GGGG-[W]WW}}'), '2026-W53')
  assert.equal(at('{{date:GGGG}}', new Date(2027, 0, 1)), '2026')
  assert.equal(at('{{date:W}}', new Date(2027, 0, 4)), '1')
})

test('what we do not know is a word or stays as it is', () => {
  assert.equal(at('{{date:Qo}}'), '날짜')
  assert.equal(at('{{date+7d}}'), '날짜')
  assert.equal(at('{{other}}'), null)
  assert.equal(at('<% tp.date.now() %>'), null)
})
