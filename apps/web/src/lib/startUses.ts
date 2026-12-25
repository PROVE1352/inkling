// The ready-made tables of the new-database start screen (docs/adr/2671-*): what the database is for, its columns
// and the views that suit them. The rows are examples for the preview and are never saved. Names are data in the
// person's language, like the built-in templates on the server (templates/builtins.ts).
import type { CollectionField, ViewConfig, ViewType } from '@inkling/shared'
import type { Locale } from '../i18n'
import type { StartColumn, StartTable } from './startTable'

export type StartUseId = 'todo' | 'vote' | 'plan' | 'list' | 'cost' | 'docs'

interface UseText {
  name: string
  hint: string
  columns: StartColumn[]
  rows: string[][]
}

export interface StartUse {
  id: StartUseId
  /** In order. `by`: the column (by position) the view groups or places rows by. */
  views: { type: ViewType; by?: number }[]
  text: Record<Locale, UseText>
}

const status = (names: [string, string, string]): StartColumn['options'] => [
  { id: 'todo', name: names[0], color: 'gray' },
  { id: 'doing', name: names[1], color: 'blue' },
  { id: 'done', name: names[2], color: 'green' },
]

/** The order on the screen. */
export const START_USE_ORDER: readonly StartUseId[] = ['todo', 'vote', 'plan', 'list', 'cost', 'docs']

const USES: Partial<Record<StartUseId, Omit<StartUse, 'id'>>> = {
  todo: {
    views: [{ type: 'table' }, { type: 'board', by: 1 }],
    text: {
      ko: {
        name: '할 일',
        hint: '상태, 담당, 마감',
        columns: [
          { name: '할 일', type: 'text' },
          { name: '상태', type: 'select', options: status(['할 일', '진행 중', '완료']) },
          { name: '담당', type: 'person' },
          { name: '마감', type: 'date' },
        ],
        rows: [
          ['발표 자료 만들기', '진행 중', '하늘', '12월 28일'],
          ['장소 예약', '할 일', '도윤', '12월 30일'],
          ['포스터 인쇄', '완료', '서아', '12월 23일'],
        ],
      },
      en: {
        name: 'To-dos',
        hint: 'Status, assignee, due',
        columns: [
          { name: 'Task', type: 'text' },
          { name: 'Status', type: 'select', options: status(['To do', 'In progress', 'Done']) },
          { name: 'Assignee', type: 'person' },
          { name: 'Due', type: 'date' },
        ],
        rows: [
          ['Make the slides', 'In progress', 'Ava', 'Dec 28'],
          ['Book a room', 'To do', 'Noah', 'Dec 30'],
          ['Print the posters', 'Done', 'Mia', 'Dec 23'],
        ],
      },
    },
  },
  vote: {
    views: [{ type: 'table' }],
    text: {
      ko: {
        name: '투표',
        hint: '눌러서 고르기, 집계',
        columns: [
          { name: '제목', type: 'text' },
          { name: '투표', type: 'votes' },
          { name: '메모', type: 'text' },
        ],
        rows: [
          ['금요일 7시', '하늘, 도윤, 서아', '학생회관 비어 있음'],
          ['토요일 2시', '하늘', ''],
          ['일요일 5시', '', '온라인'],
        ],
      },
      en: {
        name: 'Vote',
        hint: 'Press to choose, counted',
        columns: [
          { name: 'Title', type: 'text' },
          { name: 'Votes', type: 'votes' },
          { name: 'Notes', type: 'text' },
        ],
        rows: [
          ['Friday 7 pm', 'Ava, Noah, Mia', 'Student center is free'],
          ['Saturday 2 pm', 'Ava', ''],
          ['Sunday 5 pm', '', 'Online'],
        ],
      },
    },
  },
  plan: {
    views: [{ type: 'calendar', by: 1 }, { type: 'table' }],
    text: {
      ko: {
        name: '일정',
        hint: '날짜, 장소, 참석',
        columns: [
          { name: '일정', type: 'text' },
          { name: '날짜', type: 'date' },
          { name: '장소', type: 'select' },
          { name: '참석', type: 'person' },
        ],
        rows: [
          ['정기 회의', '1월 5일', '학생회관', '하늘'],
          ['중간 발표', '1월 12일', '강당', '도윤'],
        ],
      },
      en: {
        name: 'Schedule',
        hint: 'Date, place, who',
        columns: [
          { name: 'Event', type: 'text' },
          { name: 'Date', type: 'date' },
          { name: 'Place', type: 'select' },
          { name: 'Who', type: 'person' },
        ],
        rows: [
          ['Weekly meeting', 'Jan 5', 'Student center', 'Ava'],
          ['Midterm talk', 'Jan 12', 'Main hall', 'Noah'],
        ],
      },
    },
  },
  list: {
    views: [{ type: 'table' }],
    text: {
      ko: {
        name: '명단',
        hint: '소속, 연락처, 참석',
        columns: [
          { name: '이름', type: 'text' },
          { name: '소속', type: 'select' },
          { name: '연락처', type: 'text' },
          { name: '참석', type: 'checkbox' },
        ],
        rows: [
          ['하늘', '디자인', '메일', 'O'],
          ['도윤', '개발', '메일', ''],
        ],
      },
      en: {
        name: 'People',
        hint: 'Team, contact, attending',
        columns: [
          { name: 'Name', type: 'text' },
          { name: 'Team', type: 'select' },
          { name: 'Contact', type: 'text' },
          { name: 'Attending', type: 'checkbox' },
        ],
        rows: [
          ['Ava', 'Design', 'Email', 'O'],
          ['Noah', 'Engineering', 'Email', ''],
        ],
      },
    },
  },
  cost: {
    views: [{ type: 'table' }],
    text: {
      ko: {
        name: '지출',
        hint: '금액, 날짜, 분류',
        columns: [
          { name: '내역', type: 'text' },
          { name: '금액', type: 'number' },
          { name: '날짜', type: 'date' },
          { name: '분류', type: 'select' },
        ],
        rows: [
          ['간식', '32,000', '12월 20일', '식비'],
          ['현수막', '45,000', '12월 22일', '홍보'],
        ],
      },
      en: {
        name: 'Expenses',
        hint: 'Amount, date, category',
        columns: [
          { name: 'Item', type: 'text' },
          { name: 'Amount', type: 'number' },
          { name: 'Date', type: 'date' },
          { name: 'Category', type: 'select' },
        ],
        rows: [
          ['Snacks', '32', 'Dec 20', 'Food'],
          ['Banner', '45', 'Dec 22', 'Promotion'],
        ],
      },
    },
  },
  docs: {
    views: [{ type: 'table' }],
    text: {
      ko: {
        name: '자료 모음',
        hint: '링크, 분류, 읽음',
        columns: [
          { name: '제목', type: 'text' },
          { name: '분류', type: 'select' },
          { name: '링크', type: 'url' },
          { name: '읽음', type: 'checkbox' },
        ],
        rows: [
          ['작년 수상작 정리', '참고', 'example.com/a', 'O'],
          ['심사 기준', '공지', 'example.com/b', ''],
        ],
      },
      en: {
        name: 'Reading list',
        hint: 'Link, category, read',
        columns: [
          { name: 'Title', type: 'text' },
          { name: 'Category', type: 'select' },
          { name: 'Link', type: 'url' },
          { name: 'Read', type: 'checkbox' },
        ],
        rows: [
          ["Last year's winners", 'Reference', 'example.com/a', 'O'],
          ['Judging criteria', 'Notice', 'example.com/b', ''],
        ],
      },
    },
  },
}

/** The uses that can be made today, in screen order. */
export const START_USES: readonly StartUse[] = START_USE_ORDER.flatMap((id) => (USES[id] ? [{ id, ...USES[id] }] : []))

export function startUseTable(use: StartUse, locale: Locale): StartTable {
  const { columns, rows } = use.text[locale]
  return { kind: 'use', columns, rows, header: null }
}

/**
 * The use's views over the properties made from its columns (`fields[0]` is column 1: column 0 is the title). A
 * view whose property was given another type is left out: a board needs a select, a calendar a date.
 */
export function startUseViews(use: StartUse, fields: Pick<CollectionField, 'id' | 'type'>[], label: (t: ViewType) => string): { name: string; type: ViewType; config: ViewConfig }[] {
  return use.views.flatMap(({ type, by }) => {
    if (!by) return [{ name: label(type), type, config: {} }]
    const f = fields[by - 1]
    if (f?.type !== (type === 'board' ? 'select' : 'date')) return []
    return [{ name: label(type), type, config: type === 'board' ? { groupByFieldId: f.id } : { dateFieldId: f.id } }]
  })
}
