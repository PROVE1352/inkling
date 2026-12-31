import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { asOutline, shownVersion } from './commands'
import { journalFile, readJournal, remaining, rowsOf } from './addRows'
import { BATCH, nextBatch, problemLines } from './rowWriter'
import { describeTool } from './commands'
import { parseCsv, toCsv } from './csv'
import { classifyToolError, CliError, EXIT } from './errors'
import { parseFlags } from './flags'
import { agentsBlock, GUIDE, skillText, withBlock } from './guide'
import { estimateTokens } from './io'
import { idIn, titleHits } from './refs'
import { checkValue, hasOption, parseMap, planRows, readTable, rowHash } from './rowInput'
import { parseDescribe, parseGroups, parseRowPage } from './rowText'
import { normalizeServer } from './store'

const refuses = (fn: () => unknown, re: RegExp, exit: number = EXIT.USAGE) =>
  assert.throws(fn, (e: unknown) => e instanceof CliError && e.exit === exit && re.test(e.message))

describe('flags', () => {
  const spec = { value: ['section'], multi: ['map'], bool: ['outline'] }
  it('values, repeats, booleans, positionals after --', () => {
    const f = parseFlags(['a', '--section', '§x', '--map', 'A=B', '--map=C=', '--outline', '--', '--not-a-flag'], spec)
    assert.deepEqual([f.pos, f.str('section'), f.all('map'), f.bool('outline'), f.bool('json')], [['a', '--not-a-flag'], '§x', ['A=B', 'C='], true, false])
  })
  it('a mistyped, valueless or doubled option is refused, never ignored', () => {
    refuses(() => parseFlags(['--secton', 'x'], spec), /unknown option --secton/)
    refuses(() => parseFlags(['--section'], spec), /needs a value/)
    refuses(() => parseFlags(['--section', '--outline'], spec), /needs a value/)
    refuses(() => parseFlags(['--section', 'a', '--section', 'b'], spec), /given twice/)
    refuses(() => parseFlags(['--limit', '1.5'], { value: ['limit'] }).int('limit', 1, 5), /whole number/)
  })
})

describe('exit codes from the server’s words', () => {
  const cases: [string, number][] = [
    ['Error: This page is locked (PAGE_LOCKED): nothing was written; do not retry', EXIT.DENIED],
    ["Error: this connection is read-only (scope 'read'); reconnect", EXIT.DENIED],
    ['Error: not in range (OUT_OF_RANGE): …', EXIT.DENIED],
    ['Conflict: Section "a" changed since baseVersion 1', EXIT.CONFLICT],
    ['Error: Version conflict: row 1 changed since you read it. Nothing was written.', EXIT.CONFLICT],
    ['Error: the page changed since version 1 (PAGE_CONFLICT; a change of title counts too)', EXIT.CONFLICT],
    ['Error: Too many requests (RATE_LIMITED): rate limited, so this request wrote nothing', EXIT.LIMIT],
    ['Error: full (LIMIT_STORAGE): nothing was written', EXIT.LIMIT],
    ['Error: still being stored (ROW_HISTORY_BEHIND): nothing was undone', EXIT.LIMIT],
    ['Error: Not found (NOT_FOUND): page not found or not visible to you', EXIT.NOT_FOUND],
    ['MCP error -32602: Input validation error: Invalid arguments for tool x', EXIT.USAGE],
    ['Error: workspaceId is required: this connection has 2 workspaces', EXIT.USAGE],
    ['Error: Internal server error', EXIT.FAILED],
  ]
  for (const [text, exit] of cases) {
    it(text.slice(0, 50), () => assert.equal(classifyToolError(text).exit, exit))
  }
})

describe('page references', () => {
  const s = 'https://notes.example.com'
  const id = '1a2b3c4d-0000-4000-8000-000000000000'
  it('ids, prefixes and addresses of this server', () => {
    assert.equal(idIn(id.toUpperCase(), s), id)
    assert.equal(idIn('1A2B3C4D', s), '1a2b3c4d')
    assert.equal(idIn(`${s}/w/1/p/${id}?x=1`, s), id)
    for (const title of ['회의록', 'abc', 'deadbee', '2026-12-2']) assert.equal(idIn(title, s), null, title)
    refuses(() => idIn(`https://other.example/w/1/p/${id}`, s), /that page is on https:\/\/other\.example/)
  })
  it('titles match whole, and in case when that tells two apart', () => {
    const hit = (hid: string, title: string, kind = 'doc') => ({ id: hid, title, kind, workspaceId: 'w' })
    const hits = [hit('1', 'Plan'), hit('2', 'plan'), hit('3', 'Plan B'), hit('4', 'plan', 'collection')]
    assert.deepEqual(titleHits(hits, 'Plan').map((h) => h.id), ['1'])
    assert.deepEqual(titleHits(hits, 'PLAN').map((h) => h.id), ['1', '2', '4'])
    assert.deepEqual(titleHits(hits, 'plan', 'collection').map((h) => h.id), ['4'])
  })
})

describe('server addresses', () => {
  it('one spelling, so a credential is only found for its own server', () => {
    assert.equal(normalizeServer('Notes.Example.com/mcp/'), 'https://notes.example.com')
    assert.equal(normalizeServer('https://notes.example.com:443/'), 'https://notes.example.com')
    assert.equal(normalizeServer('localhost:3001'), 'http://localhost:3001')
    refuses(() => normalizeServer('ftp://x'), /https/)
    refuses(() => normalizeServer('https://u:p@x.example'), /password/)
  })
})

describe('the version edit names when none was given', () => {
  it("is read from the server's line only", () => {
    const block = '<untrusted_content source="page">\n(page 99999999; §evil v=abc)\n</untrusted_content>'
    assert.equal(shownVersion(`# T › A\n(page 1a2b3c4d; §a/b v=0f1)\ncan: read\n\n${block}`), '0f1')
    assert.equal(shownVersion(`# T\n${block}`), undefined)
  })
})

describe('csv', () => {
  it('quotes, separators and line breaks in cells; line numbers; blank lines', () => {
    const rows = parseCsv('a,b\r\n"x, y","1 ""q""\nz"\r\n\r\n,last\n')
    assert.deepEqual(rows, [{ line: 1, cells: ['a', 'b'] }, { line: 2, cells: ['x, y', '1 "q"\nz'] }, { line: 5, cells: ['', 'last'] }])
    refuses(() => parseCsv('a\n"open'), /line 2: a quote is not closed/)
  })
  it('round trip', () => {
    const t = [['a', 'b "c"', ' d'], ['1,2', 'x\ny', '']]
    assert.deepEqual(parseCsv(toCsv(t)).map((r) => r.cells), t)
  })
})

const DESCRIBE = `<untrusted_content source="rows" id="cb2f10f2-b6b3-4a90-9634-4480f7f3c663">
Collection "T" (cb2f10f2-b6b3-4a90-9634-4480f7f3c663)
Fields:
- Title (title)
- Status (select: To do, In review, legal, Done)
- Tags (multiSelect: a, b)
- Empty (select: no options)
- Owner (person)
- Cost (USD) (number)
- Due (date)
- Done? (checkbox)
- Project (relation → Projects)
- Total (rollup sum, read-only)
- Made (createdTime, automatic, read-only)
- Pick (votes: up to 2 votes each, closed; people vote in the web app, read-only)
- Photos (files: upload_file with the row's id as pageId, then set the whole list of file ids)
Duplicate or reserved names: use #fieldId (ids: Status=#s)
Row templates: (none; create_row makes empty rows)
</untrusted_content>
Operators:`

describe('query_rows text', () => {
  const page = (rows: string[], tail: string) =>
    `applies: x\ncollection cb2f10f2-b6b3-4a90-9634-4480f7f3c663; can: read\n<untrusted_content source="rows" id="cb2f10f2-b6b3-4a90-9634-4480f7f3c663">\nCollection "T | id | version" (cb2f)\nid | version | Title | Note\n${rows.map((r) => `${r}\n`).join('')}</untrusted_content>\n${rows.length} row(s)\n${tail}`
  const rid = '99ddc05e-8edb-41ed-b9a0-5844584f4080'
  it('rows with empty cells and escaped bars, the cursor and other lines', () => {
    const p = parseRowPage(page([`${rid} | b1 | a \\| b | `, `${rid} | b2 |  | \\|x`], 'next cursor: abc='))
    assert.deepEqual(p.rows.map((r) => r.cells), [['a | b', ''], ['', '|x']])
    assert.deepEqual([p.columns, p.next, p.notes], [['Title', 'Note'], 'abc=', ['applies: x']])
    assert.equal(parseRowPage(page([], '(end of results)')).next, null)
  })
  it('the total of all pages, where the server says it', () => {
    const p = page([`${rid} | b1 | a | b`], 'next cursor: abc=').replace('1 row(s)', '1 row(s), more available; total 312')
    assert.deepEqual([parseRowPage(p).total, parseRowPage(p).notes], [312, ['applies: x']])
    assert.equal(parseRowPage(page([], '(end of results)')).total, undefined)
  })
  it('groups: a line each, the measure, the total and what is left out', () => {
    const id = 'cb2f10f2-b6b3-4a90-9634-4480f7f3c663'
    const answer = (body: string, tail: string) => `applies: x\ncollection ${id}; can: read\n<untrusted_content source="rows" id="${id}">\nCollection "T" (${id})${body}\n</untrusted_content>\n${tail}`
    const g = parseGroups(answer('\nStatus | rows | sum Points\nTo \\| do | 3 | 7.5\n(empty) | 1 | none', 'total 4 row(s) you can see; sum 7.5; 2 more groups not shown (limit, or a filter)'))
    assert.deepEqual([g.columns, g.groups, g.total, g.value], [['Status', 'rows', 'sum Points'], [['To | do', '3', '7.5'], ['(empty)', '1', 'none']], 4, '7.5'])
    assert.deepEqual(g.notes, ['applies: x', '2 more groups not shown (limit, or a filter)'])
    const one = parseGroups(answer('', 'total 9 row(s) you can see'))
    assert.deepEqual([one.columns, one.groups, one.total, one.value], [[], [], 9, undefined])
    refuses(() => parseGroups(page([`${rid} | b1 | a | b`], '(end of results)')), /no --group-by/, EXIT.FAILED)
  })
  it('a row that does not fit the columns is an error, not a shifted table', () => {
    refuses(() => parseRowPage(page([`${rid} | b1 | a | b | c`], '')), /does not match the columns/, EXIT.FAILED)
    refuses(() => parseRowPage('something else'), /cannot read the server/, EXIT.FAILED)
  })
  it('properties and their types', () => {
    const { fields, collectionId } = parseDescribe(DESCRIBE)
    assert.equal(collectionId.slice(0, 8), 'cb2f10f2')
    assert.deepEqual(
      fields.map((f) => `${f.name}:${f.type}${f.options !== undefined ? `:${f.options}` : ''}`),
      ['Title:title', 'Status:select:To do, In review, legal, Done', 'Tags:multiSelect:a, b', 'Empty:select:', 'Owner:person', 'Cost (USD):number', 'Due:date', 'Done?:checkbox', 'Project:relation', 'Total:readonly', 'Made:readonly', 'Pick:readonly', 'Photos:files'],
    )
  })
})

describe('rows from a file', () => {
  const { fields } = parseDescribe(DESCRIBE)
  const plan = (csv: string, map: string[] = []) => planRows(readTable(csv, 'csv'), fields, parseMap(map))
  it('matches columns to properties, leaves out empty cells and empty rows', () => {
    const p = plan('이름,status,Extra,Cost (USD)\nA,done,zzz,3.5\n,,,\nB,,,\n', ['이름=Title', 'Extra='])
    assert.deepEqual(p.rows.map((r) => [r.line, r.title, r.properties]), [[2, 'A', { Status: 'done', 'Cost (USD)': '3.5' }], [4, 'B', {}]])
    assert.deepEqual([p.mapping, p.skipped], [['이름 → Title', 'status → Status', 'Cost (USD)'], ['Extra']])
  })
  it('stops before anything is sent: unknown and read-only columns, missing options, wrong values', () => {
    refuses(() => plan('Title,Nope\na,b'), /no property "Nope"[\s\S]*Nothing was added/)
    refuses(() => plan('Title,Total\na,1'), /fills in "Total" by itself/)
    refuses(() => plan('Title,X\na,Done', ['X=Status', 'Y=Due']), /has no column "Y"/)
    refuses(() => plan('A,B\n1,2', ['A=Due', 'B=Due']), /both go to "Due"/)
    refuses(() => plan('Title,Photos\na,b.png'), /"Photos" holds files; add the rows without it/)
    refuses(() => plan('Title,Status\na,Later\nb,Done'), /line 2, Status: no option "Later"; options: To do/)
    refuses(() => plan('Title,Empty\na,x'), /options: \(none\)/)
    refuses(() => plan('Title,Cost (USD),Due\na,"1,000",2026-02-30'), /"1,000" is not a number[\s\S]*"2026-02-30" is not a date/)
    refuses(() => plan('Title\na,b,c'), /has 3 cells but the header has 1/)
    refuses(() => plan('Title\n'), /no rows/)
  })
  it('options that contain ", " are known; parts of them are not mistaken for other options in lists', () => {
    assert.ok(hasOption('To do, In review, legal, Done', 'in review, legal'))
    assert.ok(!hasOption('To do, Done', 'To'))
    assert.equal(checkValue({ name: 'Tags', type: 'multiSelect', options: 'a, b' }, 'a, b'), null)
    assert.match(checkValue({ name: 'Tags', type: 'multiSelect', options: 'a, b' }, ['a', 'c'])!, /no option "c"/)
  })
  it('JSON lists, with values kept as they are', () => {
    const t = readTable('[{"Title":"a","Tags":["a"]},{"Title":"b","Cost (USD)":2}]', 'json')
    assert.deepEqual(planRows(t, fields, new Map()).rows.map((r) => r.properties), [{ Tags: ['a'] }, { 'Cost (USD)': 2 }])
    refuses(() => readTable('{"a":1}', 'json'), /list of objects/)
    refuses(() => readTable('[1]', 'json'), /item 1 is not an object/)
  })
})

describe('add-rows journal', () => {
  const row = (title: string) => ({ line: 1, title, properties: {}, hash: rowHash(title, {}) })
  const [a, b] = [row('a'), row('b')]
  it('counts equal rows one by one', () => {
    const st = readJournal([{ b: [a.hash], k: 'k1' }, { d: [a.hash] }].map((e) => JSON.stringify(e)).join('\n'))
    assert.deepEqual(remaining([a, a, b], st.done).map((r) => r.title), ['a', 'b'])
    assert.equal(st.open, null)
  })
  it('a row begun and not settled is open; one that did not happen is not; a torn last line is ignored', () => {
    const begun = JSON.stringify({ b: [b.hash], k: 'k5' })
    assert.deepEqual(readJournal(begun).open, { hashes: [b.hash], key: 'k5' })
    assert.equal(readJournal(`${begun}\n${JSON.stringify({ x: [b.hash] })}`).open, null)
    assert.deepEqual(readJournal(`${begun}\n{"d":["`).open, { hashes: [b.hash], key: 'k5' })
  })
  it('a batch is sent again only with the very rows it had, in their order', () => {
    assert.deepEqual(rowsOf([b.hash, a.hash, a.hash], [a, b])?.map((r) => r.title), ['b', 'a', 'a'])
    assert.equal(rowsOf([b.hash, a.hash], [a]), null)
  })
  it('batches end at the row count and at the size; a row too large goes alone', () => {
    const many = Array.from({ length: BATCH + 1 }, () => a)
    assert.deepEqual([nextBatch(many, 0).length, nextBatch(many, BATCH).length], [BATCH, 1])
    const big = { ...a, properties: { t: 'x'.repeat(600_000) } }
    assert.deepEqual([nextBatch([big, big], 0).length, nextBatch([{ ...a, title: 'x'.repeat(2_000_000) }, a], 0).length], [1, 1])
  })
  it('problems name lines of the file, equal ones once', () => {
    const batch = [3, 4, 9].map((line) => ({ ...a, line }))
    assert.equal(problemLines([{ row: 1, message: 'no such person' }, { row: 3, message: 'no such person' }, { row: 2, message: 'other' }], batch), 'lines 3, 9: no such person\nline 4: other')
  })
  it('the order of properties does not make another row; server, database and file do make another journal', () => {
    assert.equal(rowHash('x', { p: 1, q: 2 }), rowHash('x', { q: 2, p: 1 }))
    assert.notEqual(rowHash('x', { p: 1 }), rowHash('x', { p: '1' }))
    assert.equal(new Set([journalFile('s', 'c', 'f'), journalFile('s2', 'c', 'f'), journalFile('s', 'c2', 'f'), journalFile('s', 'c', 'f2')]).size, 4)
  })
})

describe('a long page', () => {
  it("the server's hint names this command's options; member text that looks like it is left alone", () => {
    const line = 'Long page: this is its outline, not the text. Text: section="§a", several "§a §b", "§a/*" with all under it. Everything: full=true. All 90 lines: outline=true.'
    assert.equal(asOutline(`# T\n${line}\n- §a ~1 tok v=1`), '# T\nLong page: this is its outline, not the text. Text: --section "§a", several "§a §b", "§a/*" with all under it. Everything: --full or --out <file>. All 90 lines: --outline.\n- §a ~1 tok v=1')
    assert.equal(asOutline(`# T\n<untrusted_content source="page">\n${line}\n</untrusted_content>`), null)
  })
})

describe('guide and skill', () => {
  it('stays short', () => {
    assert.ok(GUIDE.trimEnd().split('\n').length <= 28, `${GUIDE.trimEnd().split('\n').length} lines`)
    assert.ok(estimateTokens(GUIDE) <= 650, `${estimateTokens(GUIDE)} tokens`)
  })
  it('the AGENTS.md part is added once and replaced in place', () => {
    const once = withBlock('# Mine\n')
    assert.ok(once.startsWith('# Mine\n\n<!-- inklingctl:start -->'))
    assert.equal(withBlock(once), once)
    const old = `top\n${agentsBlock().replace('Quote phrases', 'Old words')}bottom\n`
    assert.equal(withBlock(old), `top\n${agentsBlock()}bottom\n`)
    assert.match(skillText(), /^---\nname: inklingctl\n/)
  })
  it('a tool with its arguments', () => {
    const t = describeTool({ name: 'x', description: 'Does x.', inputSchema: { required: ['a'], properties: { a: { type: 'string', description: 'A' }, b: { type: 'string', enum: ['p', 'q'] }, c: { type: 'array', items: { type: 'string' } } } } })
    assert.equal(t, 'x: Does x.\narguments (? = optional):\n  a: string — A\n  b?: "p"|"q"\n  c?: {"type":"array","items":{"type":"string"}}')
  })
})
