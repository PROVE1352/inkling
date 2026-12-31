import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BOARD_STATUS_IDS, taskBoardOf, taskStateOf } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { alikeFields, alikeTitles, titleLikeness } from './overlap'

describe('what is alike (docs/adr/3131-*)', () => {
  it('titles', () => {
    for (const [a, b] of [['1월 인력 배치안', '1월 인력 배치안 초안'], ['Grades by branch', 'Branch grades by month'], ['지점 등급표', '지점별 등급표'], ['Q3 plan', 'q3-PLAN']]) assert.ok(alikeTitles(a, b), `${a} / ${b}: ${titleLikeness(a, b)}`)
    for (const [a, b] of [['회의록 2026-12-26', '회의록 2026-12-27'], ['1월 인력 배치안', '2월 인력 배치안'], ['지점별 등급', '할인 안내안'], ['Notes', 'Budget'], ['', ''], ['!!', '??']]) assert.ok(!alikeTitles(a, b), `${a} / ${b}: ${titleLikeness(a, b)}`)
  })
  it('property names: more than 60%, and more than what every new database has', () => {
    const a = ['지점', '매출', '전년 매출', '성장률', '등급', '근거', '상태', '담당', '메모']
    assert.ok(alikeFields(a, [...a.slice(0, 8), '할인율']))
    assert.ok(!alikeFields(a, ['지점', '매출', '담당자', '전화', '주소', '메모', '상태', '담당', '우편번호']))
    assert.ok(!alikeFields(['Status', 'Assignee', 'Due'], ['Status', 'Assignee', 'Due']))
    assert.ok(!alikeFields([], []))
  })
})

describe('what counts as a board of tasks', () => {
  const board: CollectionField[] = [
    { id: 's', name: 'State', type: 'select', options: [{ id: 'x1', name: 'Next', color: 'gray' }, { id: 'x2', name: '진행 중', color: 'blue' }, { id: 'x3', name: ' Done ', color: 'green' }] },
    { id: 'p', name: 'Parent', type: 'relation', relation: { targetPageId: 'c', subItems: true } },
    { id: 'n', name: 'ID', type: 'uniqueId', uniqueId: {} },
  ]
  it('IDs, sub-tasks and a status that can be done', () => {
    assert.equal(taskBoardOf(board, 'c')?.status.id, 's')
    for (const drop of ['s', 'p', 'n']) assert.equal(taskBoardOf(board.filter((f) => f.id !== drop), 'c'), null, drop)
    assert.equal(taskBoardOf(board, 'another'), null)
  })
  it('an option means what its id says, else what its name says', () => {
    assert.deepEqual(board[0].options!.map(taskStateOf), ['todo', 'doing', 'done'])
    for (const id of BOARD_STATUS_IDS) assert.equal(taskStateOf({ id, name: 'Renamed' }), id)
    assert.deepEqual(['막힘', 'In review', '완료', 'Donation'].map((name) => taskStateOf({ id: 'q', name })), ['blocked', 'review', 'done', 'todo'])
    assert.equal(taskStateOf(undefined), 'todo')
  })
})
