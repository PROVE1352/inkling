import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { guessType, guessTypeByName, PASTE_MAX_ROWS, planStart, readStartText, toDate, toNumber, type StartTable } from './startTable'
import { START_USES, startUseTable, startUseViews } from './startUses'

const read = (text: string, header?: boolean, korean = true) =>
  readStartText(text, { header, korean, titleName: '이름', columnName: (n) => `열 ${n}` })!
const plan = (table: StartTable, korean = true) => planStart(table, { korean, person: (n) => (n === '하늘' ? 'u1' : null) })
const types = (t: StartTable) => t.columns.map((c) => c.type)
const names = (t: StartTable) => t.columns.map((c) => c.name)

describe('a type from a column name', () => {
  const cases: Record<string, string[]> = {
    date: ['날짜', '납부일', '시작일 (예정)', '생일', '마감', '완료 날짜', '회의 일정', 'Date', 'Due', 'payment date', 'Deadline'],
    number: ['금액', '회비', '참석 인원', '나이', '단가', 'Amount', 'unit price', 'Total'],
    checkbox: ['완료', '납부', '회비 납부', '참석', '읽음', '제출 여부', 'Done', 'fee paid'],
    select: ['상태', '분류', '소속', '담당 부서', '요일', 'Status', 'Project type'],
    person: ['담당', '담당자', '작성자', 'Owner', 'Assignee'],
    url: ['링크', '참고 링크', '홈페이지', 'Link', 'website', 'URL'],
    text: ['이름', '메모', '할 일', '이메일', '첨부 파일', '일정 메모', '연락처', '주소', '전화번호', 'Notes', 'phone number', 'Update', 'holiday home', 'Category name', ''],
  }
  for (const [type, list] of Object.entries(cases)) {
    it(type, () => assert.deepEqual(list.map((n) => [n, guessTypeByName(n)]), list.map((n) => [n, type])))
  }
})

describe('a type from the values', () => {
  it('values win over the name; without values the name decides', () => {
    assert.equal(guessType(['32,000', '45,000원'], '메모'), 'number')
    assert.equal(guessType(['미정', '2026-12-20'], '날짜'), 'text')
    assert.equal(guessType(['', ' '], '날짜'), 'date')
  })
  it('number only when nothing of the text is lost', () => {
    assert.equal(guessType(['₩20,000', '₩3,500'], ''), 'number')
    assert.equal(guessType(['3개', '10개'], ''), 'number')
    for (const v of [['01012345678'], ['+821012345678'], ['007', '12'], ['12345678901234567890'], ['12E3'], ['3개', '5점'], ['$3', '₩3'], ['50%'], ['2026.10', '2026.11']]) assert.equal(guessType(v, ''), 'text', v.join())
    assert.equal(guessType(['0', '-3.5', '0.25'], ''), 'number')
  })
  it('dates: the spellings of Korean sheets, without a time of day', () => {
    const day = new Date('2026-12-25T00:00:00')
    for (const s of ['2026-12-20', '2026/12/20', '2026.12.20', '2026. 12. 20.', '2026년 12월 20일', '2026-12-20 (일)', '2026-12-20 0:00:00', '12월 20일']) assert.equal(toDate(s, day), '2026-12-20', s)
    assert.equal(toDate('1월 5일', day), '2027-01-05', 'the nearest one')
    for (const s of ['2026-12-20 14:30', '2026-13-01', '13월 1일', '2월 30일', '1.5', '20261220']) assert.equal(toDate(s, day), null, s)
    assert.equal(guessType(['2026-12-20 14:30'], ''), 'text')
  })
  it('o/x: x is "no" beside an o or in Korean, a tick in an English sheet', () => {
    const t = read('이름\t납부\n하늘\tO\n도윤\tX', undefined, false)
    assert.deepEqual(plan(t, false).rows.map((r) => Object.values(r.props)), [[true], [false]])
    const x = 'Name\tPaid\nAva\tx\nMia\t'
    assert.deepEqual(plan(read(x, undefined, false), false).rows.map((r) => Object.values(r.props)), [[true], []])
    assert.deepEqual(plan(read(x), true).rows.map((r) => Object.values(r.props)), [[false], []])
    assert.equal(guessType(['1', '0'], ''), 'number')
  })
  it('links and repeated words', () => {
    assert.equal(guessType(['https://a.kr/x', 'http://b.kr'], ''), 'url')
    assert.equal(guessType(['식비', '홍보', '식비', '홍보'], ''), 'select')
    assert.equal(guessType(['식비', '홍보'], ''), 'text')
  })
})

describe('reading what was typed or pasted', () => {
  it('nothing typed: null', () => {
    assert.equal(readStartText('  \n ', { titleName: '', columnName: String }), null)
  })
  it('column names only', () => {
    const t = read('이름, 날짜, 금액, 완료')
    assert.deepEqual([t.kind, names(t), types(t), t.rows, t.header], ['names', ['이름', '날짜', '금액', '완료'], ['text', 'date', 'number', 'checkbox'], [], null])
    assert.deepEqual(names(read('이름')), ['이름'])
    assert.deepEqual(names(read('이름, 날짜, 날짜')), ['이름', '날짜', '날짜 2'], 'two of one name stay two')
  })
  it('a copied sheet: names from the first line, types from the values', () => {
    const t = read('이름\t납부일\t회비\t납부\n하늘\t2026-12-20\t20,000\tO\n도윤\t2026-12-21\t20,000\tO\n서아\t\t20,000\tX')
    assert.deepEqual([t.kind, types(t), t.rows.length, t.header], ['sheet', ['text', 'date', 'number', 'checkbox'], 3, true])
    const p = plan(t)
    assert.deepEqual(p.problems, [])
    assert.deepEqual(p.rows.map((r) => [r.title, ...p.fields.map((f) => r.props[f.id])]), [
      ['하늘', '2026-12-20', 20000, true],
      ['도윤', '2026-12-21', 20000, true],
      ['서아', undefined, 20000, false],
    ])
  })
  it('CSV with commas, quotes and line breaks inside quotes', () => {
    const t = read('이름,메모\n"김, 하늘","그는 ""좋다""고 했다"\n도윤, "첫 줄\n둘째 줄"')
    assert.deepEqual(t.rows, [['김, 하늘', '그는 "좋다"고 했다'], ['도윤', '첫 줄\n둘째 줄']])
  })
  it('quotes that are part of the text stay, and swallow nothing', () => {
    const t = read('제목\t메모\n"안녕" 하고\t좋음\n5" 모니터\t큼\n"끝나지 않음\t셋')
    assert.deepEqual(t.rows, [['"안녕" 하고', '좋음'], ['5" 모니터', '큼'], ['"끝나지 않음', '셋']])
  })
  it('a list: one row per line, without its bullets and numbers', () => {
    const t = read('- 빈 강의실 찾기\n• 중고 교재, 장터\n3. 버스 알림\n1.5리터 물\n\n-5도')
    assert.deepEqual([t.kind, t.header, names(t)], ['items', false, ['이름']])
    assert.deepEqual(t.rows, [['빈 강의실 찾기'], ['중고 교재, 장터'], ['버스 알림'], ['1.5리터 물'], ['-5도']])
    const named = read('할 일\n장 보기\n청소', true)
    assert.deepEqual([names(named), named.rows], [['할 일'], [['장 보기'], ['청소']]])
  })
  it('is the first line names? guessed, and the person decides', () => {
    assert.equal(read('하늘\t2026-12-20\n도윤\t2026-12-21').header, false)
    assert.equal(read('No\t이름\n1\t하늘').header, true)
    assert.equal(read('구분,2025,2026\n식비,100,200').header, true)
    assert.equal(read('하늘,O\n도윤,X').header, false)
    const text = '하늘\t디자인\n도윤\t개발'
    assert.deepEqual([read(text).header, read(text).rows.length], [true, 1])
    const t = read(text, false)
    assert.deepEqual([names(t), t.rows], [['이름', '열 2'], [['하늘', '디자인'], ['도윤', '개발']]])
    // one copied row is a row, not names
    const one = read('하늘\t2026-12-20\t20,000')
    assert.deepEqual([one.kind, one.rows], ['sheet', [['하늘', '2026-12-20', '20,000']]])
  })
  it('no value is left out: ragged rows, a nameless column, blank lines and columns', () => {
    const t = read('이름\t회비\t\t\n하늘\t1\t덤\t\n\t\t\t\n도윤\n서아\t2\t\t\t끝')
    assert.deepEqual(names(t), ['이름', '회비', '열 3', '열 4'])
    assert.deepEqual(t.rows, [['하늘', '1', '덤', ''], ['도윤', '', '', ''], ['서아', '2', '', '끝']])
  })
})

describe('the plan', () => {
  it(`more than ${PASTE_MAX_ROWS} rows is said before anything is made`, () => {
    const lines = (n: number) => ['이름\t금액', ...Array.from({ length: n }, (_, i) => `행 ${i}\t${i}`)].join('\r\n')
    const full = plan(read(lines(PASTE_MAX_ROWS)))
    assert.deepEqual([full.rows.length, full.problems], [PASTE_MAX_ROWS, []])
    assert.deepEqual(plan(read(lines(PASTE_MAX_ROWS + 1))).problems, [{ why: 'rows' }])
    assert.deepEqual(plan(read(Array.from({ length: PASTE_MAX_ROWS + 1 }, (_, i) => `줄 ${i}`).join('\n'))).problems, [{ why: 'rows' }])
    assert.deepEqual(plan(read(Array.from({ length: 201 }, (_, i) => `c${i}`).join('\t'))).problems, [{ why: 'columns' }])
  })
  it('a type some value does not fit stops, and names the value', () => {
    const t = read('이름\t회비\t담당\n하늘\t만원\t하늘\n도윤\t2\t모름\n서아\t없음\t')
    t.columns[1].type = 'number'
    t.columns[2].type = 'person'
    const p = plan(t)
    assert.deepEqual(p.problems, [{ why: 'misfit', column: 1, count: 2, value: '만원', row: 1 }, { why: 'misfit', column: 2, count: 1, value: '모름', row: 2 }])
    assert.equal(p.rows[0].props[p.fields[1].id], 'u1')
  })
  it('select options come from the values, as they are written; too many or too long stops', () => {
    const t = read('이름\t분류\na\t식비\nb\tFood\nc\tfood\nd\t식비')
    t.columns[1].type = 'select'
    const p = plan(t)
    assert.deepEqual(p.fields[0].options?.map((o) => o.name), ['식비', 'Food', 'food'])
    assert.deepEqual(p.problems, [])
    const many = read(['이름\t분류', ...Array.from({ length: 51 }, (_, i) => `r${i}\t값${i}`)].join('\n'))
    many.columns[1].type = 'select'
    assert.deepEqual(plan(many).problems, [{ why: 'options', column: 1 }])
  })
  it('a title over 300 characters or a text over 10,000 stops', () => {
    assert.deepEqual(plan(read(`이름\t메모\n하늘\t좋음\n${'가'.repeat(301)}\t`)).problems, [{ why: 'long', column: 0, row: 2, max: 300 }])
    assert.deepEqual(plan(read(`이름\t메모\n하늘\t${'가'.repeat(10_001)}`)).problems, [{ why: 'long', column: 1, row: 1, max: 10_000 }])
  })
})

describe('a votes column (docs/adr/2901-*)', () => {
  it('is found by its name when it is empty; with values it stays text', () => {
    assert.equal(read('후보\t투표\n금요일\t\n토요일\t').columns[1].type, 'votes')
    assert.equal(read('후보\t투표\n금요일\t하늘, 도윤\n토요일\t').columns[1].type, 'text')
  })
  it('chosen by hand over values: nobody\'s vote is put in, and the screen says so', () => {
    const table = read('후보\t투표\n금요일\t하늘, 도윤\n토요일\t3')
    table.columns[1].type = 'votes'
    const { fields, rows, problems } = plan(table)
    assert.equal(problems[0]?.why, 'misfit')
    assert.ok(rows.every((r) => !(fields[0].id in (r.props ?? {}))))
  })
})

describe('the ready-made uses', () => {
  it('in the order of the screen', async () => {
    const { START_USE_ORDER } = await import('./startUses')
    assert.deepEqual(START_USE_ORDER, ['todo', 'vote', 'plan', 'list', 'cost', 'docs'])
    assert.deepEqual(START_USES.map((u) => u.id), [...START_USE_ORDER])
  })
  it('both languages have the same columns, and every example fits its type', () => {
    for (const u of START_USES) {
      assert.deepEqual(u.text.ko.columns.map((c) => c.type), u.text.en.columns.map((c) => c.type), u.id)
      for (const l of ['ko', 'en'] as const) for (const r of u.text[l].rows) assert.equal(r.length, u.text[l].columns.length, u.id)
    }
  })
  it('views: to-dos as table and board, a schedule as calendar and table, the rest as a table', () => {
    const views = START_USES.map((u) => {
      const { fields } = planStart({ ...startUseTable(u, 'ko'), rows: [] }, { person: () => null })
      return [u.id, startUseViews(u, fields, (v) => v).map((v) => [v.type, fields.find((f) => f.id === (v.config.groupByFieldId ?? v.config.dateFieldId))?.name])]
    })
    assert.deepEqual(views, [
      ['todo', [['table', undefined], ['board', '상태']]],
      ['vote', [['table', undefined]]],
      ['plan', [['calendar', '날짜'], ['table', undefined]]],
      ['list', [['table', undefined]]],
      ['cost', [['table', undefined]]],
      ['docs', [['table', undefined]]],
    ])
    const todo = START_USES[0]
    assert.deepEqual(startUseViews(todo, [{ id: 'a', type: 'text' }], (v) => v).map((v) => v.type), ['table'], 'no board over a column that is no select')
  })
})

it('toNumber', () => {
  assert.deepEqual(['1,234.5', '₩3', '20,000원', '1,23', '007', 'NaN', ''].map(toNumber), [1234.5, 3, 20000, null, null, null, null])
})
