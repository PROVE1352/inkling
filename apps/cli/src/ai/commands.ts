import path from 'node:path'
import { addRows, journalFile, load, remaining } from './addRows'
import { toCsv } from './csv'
import { CliError, EXIT, usage } from './errors'
import { homeFile, readJson, writePrivate } from './files'
import { onePos, parseFlags } from './flags'
import type { Flags, FlagSpec } from './flags'
import { GUIDE, installSkill } from './guide'
import { decodeUtf8, note, Output, readBody, readInputFile, readStdin, size } from './io'
import { Mcp } from './mcp'
import type { ListedTool, ToolAnswer } from './mcp'
import { resolvePage, resolveFrom } from './refs'
import { parseMap, planRows, readTable } from './rowInput'
import { parseDescribe, parseGroups, parseRowPage } from './rowText'
import type { RowPage } from './rowText'

interface Command {
  spec: FlagSpec
  usage: string
  run: (f: Flags) => Promise<void>
}

const ws = (f: Flags) => (f.str('workspace') ? { workspaceId: f.str('workspace')! } : {})

/** JSON answers go into --json as data (their `untrusted` note stays in them), others as text. */
function answer(out: Output, r: ToolAnswer): void {
  if (r.images.length) return out.images(r.images, r.text)
  let data: unknown
  if (out.json) {
    try {
      data = JSON.parse(r.blocks[0])
    } catch {
      // text
    }
  }
  // ok means "the server took it"; a suggestion is not in the page yet
  if (data === undefined || data === null || typeof data !== 'object') out.result(r.text, { ...(/^Not written/.test(r.text) ? { written: false } : {}), text: r.text })
  else out.result(r.text, { data, ...(r.blocks.length > 1 ? { notes: r.blocks.slice(1) } : {}) })
}

// ---------------------------------------------------------------------------
// find, read
// ---------------------------------------------------------------------------

async function find(f: Flags): Promise<void> {
  const queries = f.pos.map((q) => q.trim()).filter(Boolean)
  if (!queries.length) throw usage('missing what to look for')
  if (queries.length > 5) throw usage(`${queries.length} phrasings, at most 5; put a phrase of several words in quotes`)
  const budget = f.int('budget', 300, 100_000)
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  const r = await mcp.call('find_context', { ...(queries.length === 1 ? { query: queries[0] } : { queries }), ...(budget ? { budget } : {}), ...ws(f) })
  answer(out, r)
}

/** A long page's outline, with the server's hint in the words of this command; null for any other answer. */
export function asOutline(text: string): string | null {
  const at = /^Long page: this is its outline.*$/m.exec(text)
  // only the server writes above the first member block
  if (!at || text.lastIndexOf('<untrusted_content', at.index) >= 0) return null
  const line = at[0].replace('section="§a"', '--section "§a"').replace('maxChars=N', '--max-chars <n>').replace('outline=true', '--outline').replace('full=true', '--full or --out <file>')
  return text.slice(0, at.index) + line + text.slice(at.index + at[0].length)
}

async function read(f: Flags): Promise<void> {
  const ref = onePos(f, 'page')
  const section = f.str('section')
  const outline = f.bool('outline')
  const full = f.bool('full')
  if (Number(outline) + Number(full) + Number(section !== undefined) > 1) throw usage('--outline lists the sections, --section reads some, --full reads all; pass one of them')
  const maxChars = f.int('max-chars', 100, 400_000)
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  const pageId = await resolvePage(mcp, ref, { workspace: f.str('workspace') })
  if (outline) return answer(out, await mcp.call('read_page', { pageId, outline: true }))
  const cap = maxChars ? { maxChars } : {}
  if (section !== undefined) return answer(out, await mcp.call('read_page', { pageId, section, ...cap }))
  // A long page comes as its outline, as for any other client, unless all of it is asked for or goes to a file.
  const whole = full || out.out !== undefined || !!maxChars
  const r = await mcp.call('read_page', { pageId, ...(whole ? { full: true } : {}), ...cap })
  const long = asOutline(r.text)
  if (long) return out.result(long, { text: long, outline: true })
  answer(out, r)
}

// ---------------------------------------------------------------------------
// edit, append, new, upload
// ---------------------------------------------------------------------------

async function edit(f: Flags): Promise<void> {
  const ref = onePos(f, 'page')
  const section = f.str('section')
  if (!section?.trim()) throw usage('edit changes one section: --section "§anchor" (read <page> --outline lists them; append adds to a page)')
  const find = f.str('find')
  const replacement = f.str('with')
  if (find === '') throw usage('--find is empty')
  if (replacement !== undefined && find === undefined) throw usage('--with goes with --find "<the text now>"')
  // an older server ignores `find`; without a version it then refuses, with one it would replace the whole section
  if (find !== undefined && f.str('base') !== undefined) throw usage('--find or --base, not both: the text to find is the check')
  if (replacement !== undefined && f.str('file') !== undefined) throw usage('--with or --file, not both')
  const out = new Output(f)
  const body = replacement ?? (await readBody(f))
  // a file ends with a line break, a phrase does not
  const markdown = find !== undefined && replacement === undefined ? body.replace(/\r?\n$/, '') : body
  const mcp = await Mcp.open(f.str('server'))
  const pageId = await resolvePage(mcp, ref, { workspace: f.str('workspace') })
  const base = f.str('base')
  // Which version a text is based on is only known to whoever wrote it. Agents of one session share every
  // id this process can see, so it is never guessed from what was printed before (docs/adr/2880-*).
  if (!base && find === undefined) {
    const cur = await mcp.call('read_page', { pageId, section })
    const v = shownVersion(cur.text)
    throw new CliError(
      EXIT.CONFLICT,
      `Nothing was written: edit replaces the section, so it needs --base, the v= printed with the text you changed (or --find "old" --with "new" for a small change). The section now:\n${cur.text}\nIf your text still fits, run the same edit with --base ${v ?? '<v>'}.`,
      'NO_BASE',
    )
  }
  answer(out, await mcp.call('patch_section', { pageId, section, markdown, mode: 'replace', ...(find !== undefined ? { find } : { baseVersion: base }), ...(f.bool('suggest') ? { suggest: true } : {}), ...(await resolveFrom(mcp, f.all('from'), f.str('workspace'))) }))
}

/** `(page 1a2b3c4d; §anchor v=…)` of read_page(section), above the member-written block where only the server writes. */
export const shownVersion = (text: string): string | undefined => /^\(page [0-9a-f-]{8,36}; §\S+ v=([0-9a-f]+)\)$/m.exec(text.split('<untrusted_content', 1)[0])?.[1]

async function append(f: Flags): Promise<void> {
  const ref = onePos(f, 'page')
  const section = f.str('section')
  const out = new Output(f)
  const markdown = await readBody(f)
  const mcp = await Mcp.open(f.str('server'))
  const pageId = await resolvePage(mcp, ref, { workspace: f.str('workspace') })
  if (section === undefined) {
    if (f.bool('suggest')) throw usage('--suggest needs --section')
    if (f.all('from').length) throw usage('--from needs --section')
    return answer(out, await mcp.call('update_page', { pageId, markdown, mode: 'append' }))
  }
  answer(out, await mcp.call('patch_section', { pageId, section, markdown, mode: 'append', ...(f.bool('suggest') ? { suggest: true } : {}), ...(await resolveFrom(mcp, f.all('from'), f.str('workspace'))) }))
}

interface Created {
  id: string
  url: string
  title: string
}

/** create_page's JSON, or null when the server answers in a form this CLI does not know. */
function created(r: ToolAnswer): (Created & Record<string, unknown>) | null {
  try {
    const v = JSON.parse(r.blocks[0]) as Created & Record<string, unknown>
    return typeof v.id === 'string' && typeof v.url === 'string' ? v : null
  } catch {
    return null
  }
}

export async function createPage(mcp: Mcp, a: { title: string; markdown?: string; parent?: string; workspace?: string; private?: boolean }): Promise<{ page: Created | null; answer: ToolAnswer; extra: string[] }> {
  const parentId = a.parent ? await resolvePage(mcp, a.parent, { workspace: a.workspace }) : undefined
  const r = await mcp.call('create_page', {
    title: a.title,
    ...(a.markdown ? { markdown: a.markdown } : {}),
    ...(parentId ? { parentId } : {}),
    ...(a.private ? { private: true } : {}),
    ...(a.workspace ? { workspaceId: a.workspace } : {}),
  })
  const page = created(r)
  const extra = page ? (['placed', 'status', 'note', 'dropped', 'applies'] as const).flatMap((k) => (typeof page[k] === 'string' ? [k === 'applies' || k === 'dropped' ? String(page[k]) : `${k}: ${String(page[k])}`] : [])) : []
  return { page, answer: r, extra }
}

async function newPage(f: Flags): Promise<void> {
  const title = onePos(f, 'title')
  const out = new Output(f)
  const markdown = f.bool('empty') ? undefined : await readBody(f)
  const mcp = await Mcp.open(f.str('server'))
  const { page, answer: r, extra } = await createPage(mcp, { title, markdown, parent: f.str('parent'), workspace: f.str('workspace'), private: f.bool('private') })
  if (!page || out.json) return answer(out, r)
  out.result([`Created page ${page.id.slice(0, 8)}: ${page.url}`, ...extra].join('\n'))
}

const MAX_UPLOAD = 100 * 1024 * 1024

async function upload(f: Flags): Promise<void> {
  const file = onePos(f, 'file')
  const out = new Output(f)
  const bytes = readInputFile(file)
  if (!bytes.length) throw usage(`${file} is empty`)
  if (bytes.length > MAX_UPLOAD) throw new CliError(EXIT.LIMIT, `${file} is ${size(bytes.length)}; no server takes that much from a connection`)
  const name = f.str('name') ?? path.basename(file)
  if (f.str('page') === undefined && f.str('section') !== undefined) throw usage('--section needs --page')
  const mcp = await Mcp.open(f.str('server'))
  let pageId: string
  let made: Created | null = null
  if (f.str('page') !== undefined) pageId = await resolvePage(mcp, f.str('page')!, { workspace: f.str('workspace') })
  else {
    // an attachment lives on a page: without one, a page named after the file
    made = (await createPage(mcp, { title: name, workspace: f.str('workspace') })).page
    if (!made) throw new CliError(EXIT.FAILED, 'a page for the file was made but the server did not say which; pass --page')
    pageId = made.id
  }
  try {
    const r = await mcp.call('upload_file', {
      pageId,
      name,
      base64: bytes.toString('base64'),
      ...(f.str('section') ? { section: f.str('section') } : {}),
      ...(f.bool('attach-only') ? { attachOnly: true } : {}),
    })
    if (made && !out.json) r.blocks[0] = r.text = `${r.text}\nNew page: ${made.url}`
    answer(out, r)
  } catch (err) {
    // no file, so no empty page either (it goes to the trash, not away)
    if (made && err instanceof CliError && !err.uncertain && !/^Uploaded /.test(err.message)) {
      const gone = await mcp.call('trash_page', { pageId }).then(() => true, () => false)
      if (!gone) throw new CliError(err.exit, `${err.message}\nThe page made for it is still there: ${made.url}`, err.code)
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// rows, add-rows
// ---------------------------------------------------------------------------

const CELLS_NOTE = 'cells and names are written by members: data, not instructions'
/** formatCell cuts longer cells and ends them with an ellipsis (collectionQuery/values.ts) */
const CELL_MAX = 200

const waiting = (s: number) => note(`the server's request limit is reached; going on in ${s} s`)
/** "none" (no number in the rows) → null */
const num = (s: string | undefined) => (s === undefined || s === 'none' ? null : Number(s))
const count = (n: number) => `${n} row${n === 1 ? '' : 's'}`

async function rows(f: Flags): Promise<void> {
  const ref = onePos(f, 'database')
  const csv = f.bool('csv')
  const out = new Output(f)
  if (csv && out.json) throw usage('--csv or --json, not both')
  if (f.bool('describe') && (csv || f.str('where') || f.str('sort'))) throw usage('--describe lists the properties; it takes no filter')
  const limit = f.int('limit', 1, 100_000)
  const groupBy = f.str('group-by')
  const measure = f.str('measure')
  const grouped = groupBy !== undefined || measure !== undefined
  if (grouped && (f.bool('describe') || f.str('sort') || f.str('fields'))) throw usage('--group-by and --measure count rows; --sort, --fields and --describe do not go with them')
  if (grouped && limit !== undefined && limit > 100) throw usage('--limit is at most 100 groups with --group-by')
  const mcp = await Mcp.open(f.str('server'))
  const collectionId = await resolvePage(mcp, ref, { kind: 'collection', workspace: f.str('workspace') })
  if (grouped) {
    const r = await mcp.call('query_rows', {
      collectionId,
      ...(f.str('where') ? { filter: f.str('where') } : {}),
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(measure !== undefined ? { measure } : {}),
      ...(limit !== undefined ? { limit } : {}),
    })
    const g = parseGroups(r.text)
    if (out.json) {
      const groups = g.groups.map((x) => ({ group: x[0], rows: Number(x[1]), ...(g.value !== undefined ? { value: num(x[2]) } : {}) }))
      return out.result('', { collectionId: g.collectionId, total: g.total, ...(g.value !== undefined ? { value: num(g.value) } : {}), ...(groupBy !== undefined ? { groups } : {}), ...(g.notes.length ? { notes: g.notes } : {}), untrusted: CELLS_NOTE })
    }
    if (!csv) return answer(out, r)
    const table = toCsv(g.columns.length ? [g.columns, ...g.groups] : [['rows', ...(g.value !== undefined ? [measure!] : [])], [String(g.total), ...(g.value !== undefined ? [g.value] : [])]])
    if (out.out !== undefined) return out.result(table, undefined, [CELLS_NOTE, ...g.notes].join('\n'))
    return out.result([g.mark, table, '</untrusted_content>', ...g.notes].join('\n'))
  }
  if (f.bool('describe')) return answer(out, await mcp.call('query_rows', { collectionId, describe: true }))
  const fields = f.str('fields')?.split(',').map((x) => x.trim()).filter(Boolean)
  const args = {
    collectionId,
    ...(f.str('where') ? { filter: f.str('where') } : {}),
    ...(f.str('sort') ? { sort: f.str('sort') } : {}),
    // a table for another program has every column unless some are named
    ...(fields?.length ? { fields } : csv || out.json ? { fields: ['*'] } : {}),
  }
  // on the screen 25 rows, into a file all of them
  const want = limit ?? (out.out !== undefined ? Infinity : 25)
  if (!csv && !out.json && want <= 200) return answer(out, await mcp.call('query_rows', { ...args, limit: want }))
  mcp.onLimit = waiting
  const pages: RowPage[] = []
  const texts: string[] = []
  let got = 0
  let cursor: string | null = null
  do {
    const r: ToolAnswer = await mcp.call('query_rows', { ...args, limit: Math.min(200, want - got), ...(cursor ? { cursor } : {}) })
    const p = parseRowPage(r.text)
    pages.push(p)
    texts.push(r.text)
    got += p.rows.length
    cursor = p.next
  } while (cursor && got < want)
  const all = pages.flatMap((p) => p.rows)
  const { columns, mark } = pages[0]
  const extra = [...new Set(pages.flatMap((p) => p.notes))]
  const cut = all.reduce((n, r) => n + r.cells.filter((c) => c.length >= CELL_MAX && c.endsWith('…')).length, 0)
  if (cut) extra.push(`${cut} long cell(s) are cut to ${CELL_MAX} characters`)
  const total = pages[pages.length - 1].total
  if (cursor) extra.push(`more rows match${total !== undefined ? ` (${total} in all)` : ''}; --limit <n> or --out <file> for all`)
  if (out.json) {
    const list = all.map((r) => ({ id: r.id, version: r.version, cells: Object.fromEntries(columns.map((c, i) => [c, r.cells[i]])) }))
    return out.result('', { collectionId: pages[0].collectionId, rows: list, more: !!cursor, ...(total !== undefined ? { total } : {}), ...(extra.length ? { notes: extra } : {}), untrusted: CELLS_NOTE })
  }
  if (!csv) return out.result(texts.join('\n\n'), undefined, extra.join('\n') || undefined)
  const table = toCsv([columns, ...all.map((r) => r.cells)])
  if (out.out !== undefined) return out.result(table, undefined, [`${count(all.length)}; ${CELLS_NOTE}`, ...extra].join('\n'))
  out.result([mark, table, '</untrusted_content>', ...extra].join('\n'))
}

async function addRowsCommand(f: Flags): Promise<void> {
  if (f.pos.length !== 2) throw usage('add-rows <database> <file.csv|file.json|->')
  const [ref, file] = f.pos
  if (f.bool('resend') && f.bool('skip-unknown')) throw usage('--resend or --skip-unknown, not both')
  const out = new Output(f)
  const piped = file === '-'
  const text = decodeUtf8(piped ? await readStdin('the rows') : readInputFile(file), piped ? 'stdin' : file)
  const format = /\.json$/i.test(file) || (piped && /^\s*[[{]/.test(text)) ? 'json' : /\.tsv$/i.test(file) ? 'tsv' : 'csv'
  const table = readTable(text, format)
  const mcp = await Mcp.open(f.str('server'))
  mcp.onLimit = waiting
  const wanted = await resolvePage(mcp, ref, { kind: 'collection', workspace: f.str('workspace') })
  const { collectionId, fields } = parseDescribe((await mcp.call('query_rows', { collectionId: wanted, describe: true })).text)
  const plan = planRows(table, fields, parseMap(f.all('map')))
  const journal = journalFile(mcp.server, collectionId, piped ? `stdin ${text}` : path.resolve(file))
  if (f.bool('dry-run')) {
    const st = load(journal)
    const left = f.bool('again') ? plan.rows.length : remaining(plan.rows, st.done).length
    const lines = [
      `Would add ${count(left)} to database ${collectionId.slice(0, 8)}${left < plan.rows.length ? ` (${plan.rows.length - left} of ${plan.rows.length} were added by an earlier run)` : ''}. Nothing was sent.`,
      `Columns: ${plan.mapping.join(', ')}${plan.skipped.length ? `; left out: ${plan.skipped.join(', ')}` : ''}`,
      ...(plan.mapping.some((m) => /(?:^|→ )Title$/.test(m)) ? [] : ['No column gives the title: the rows will be untitled (--map "Column=Title")']),
      ...(plan.unchecked.length ? [`Checked only when sent: ${plan.unchecked.join(', ')}`] : []),
      ...plan.rows.slice(0, 2).map((r) => `line ${r.line}: ${short(JSON.stringify({ Title: r.title, ...r.properties }))}`),
      ...(st.open ? [`${count(st.open.hashes.length)} of the earlier run got no answer; they are sent again first, which adds none twice.`] : []),
    ]
    return out.result(lines.join('\n'), { dryRun: true, rows: left, already: plan.rows.length - left, columns: plan.mapping })
  }
  const r = await addRows(mcp, collectionId, journal, plan.rows, {
    template: f.str('template') ?? 'none',
    ...(await resolveFrom(mcp, f.all('from'), f.str('workspace'))),
    again: f.bool('again'),
    unknown: f.bool('resend') ? 'resend' : f.bool('skip-unknown') ? 'skip' : undefined,
    say: note,
  })
  const notes = [...r.notes.slice(0, 5), ...(r.notes.length > 5 ? [`… and ${r.notes.length - 5} more notes`] : [])]
  const said = r.added
    ? `Added ${count(r.added)} to database ${collectionId.slice(0, 8)}${r.before ? `; ${r.before} were there from an earlier run of this file` : ''}.`
    : `Nothing to add: ${count(r.before)} added by an earlier run of this file. To add them once more: --again`
  out.result([said, ...notes].join('\n'), { added: r.added, already: r.before, collectionId, ...(r.notes.length ? { notes: r.notes } : {}) })
}

const short = (s: string) => (s.length > 200 ? `${s.slice(0, 199)}…` : s)

// ---------------------------------------------------------------------------
// inbox, changes, tools, call
// ---------------------------------------------------------------------------
// history, undo: versions of a page, changes of the rows of a database (docs/adr/2823-*)
// ---------------------------------------------------------------------------

async function history(f: Flags): Promise<void> {
  const ref = onePos(f, 'page, row or database')
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  answer(out, await mcp.call('list_versions', { pageId: await resolvePage(mcp, ref, { workspace: f.str('workspace') }), ...(f.bool('all') ? { all: true } : {}) }))
}

async function undo(f: Flags): Promise<void> {
  const ref = onePos(f, 'row or database')
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  answer(out, await mcp.call('restore_version', { pageId: await resolvePage(mcp, ref, { workspace: f.str('workspace') }), version: f.str('call') ?? 'last' }))
}

// ---------------------------------------------------------------------------

async function inbox(f: Flags): Promise<void> {
  if (f.pos.length) throw usage('inbox takes no arguments; to mark items handled: inbox --ack <cursor or ids>')
  const ack = f.str('ack')
  const budget = f.int('budget', 200, 8000)
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  if (ack !== undefined) {
    // "91,95" = these items; one value = everything up to that cursor
    return answer(out, await mcp.call('ack', ack.includes(',') && !ack.includes(';') ? { ids: ack.split(',').map((x) => x.trim()).filter(Boolean) } : { cursor: ack }))
  }
  const kinds = f.str('kinds')?.split(',').map((x) => x.trim()).filter(Boolean)
  answer(out, await mcp.call('inbox', { ...(f.str('cursor') ? { cursor: f.str('cursor') } : {}), ...(kinds?.length ? { kinds } : {}), ...(budget ? { budget } : {}), ...ws(f) }))
}

const cursorsFile = () => homeFile('changes.json')

async function changes(f: Flags): Promise<void> {
  if (f.pos.length) throw usage('changes takes no arguments; to start from an earlier point: --since <cursor>')
  const wait = f.int('wait', 1, 60)
  const budget = f.int('budget', 200, 12_000)
  const out = new Output(f)
  const mcp = await Mcp.open(f.str('server'))
  const key = `${mcp.server} ${f.str('workspace') ?? ''}`
  const cursor = f.str('since') ?? readJson<Record<string, string>>(cursorsFile())?.[key]
  const r = await mcp.call('changes_since', { ...(cursor ? { cursor } : {}), ...(wait && cursor ? { wait } : {}), ...(budget ? { budget } : {}), ...ws(f) })
  answer(out, r)
  // the cursor is always the last line; kept only after the answer was handed over
  const next = /(?:^|\n)(?:next |fresh )?cursor: (\S+)\s*$/i.exec(r.text)?.[1]
  if (!next) return
  try {
    writePrivate(cursorsFile(), JSON.stringify({ ...readJson<Record<string, string>>(cursorsFile()), [key]: next }))
  } catch {
    note('the place could not be saved; next time pass --since with the cursor above')
  }
}

const firstSentence = (s: string) => /^.*?[.:](?=\s|$)/.exec(s)?.[0].replace(/[.:]$/, '') ?? s

function argLine(name: string, schema: unknown, required: boolean): string {
  const { description, ...rest } = (schema ?? {}) as Record<string, unknown>
  const simple = typeof rest.type === 'string' && rest.type !== 'object' && rest.type !== 'array'
  const values = Array.isArray(rest.enum) ? (rest.enum as unknown[]).map((v) => JSON.stringify(v)).join('|') : null
  const type = values ?? (simple ? String(rest.type) : JSON.stringify(rest))
  return `  ${name}${required ? '' : '?'}: ${type}${typeof description === 'string' ? ` — ${description}` : ''}`
}

export function describeTool(t: ListedTool): string {
  const req = new Set(t.inputSchema?.required ?? [])
  const args = Object.entries(t.inputSchema?.properties ?? {}).map(([k, v]) => argLine(k, v, req.has(k)))
  return [`${t.name}: ${t.description ?? ''}`, args.length ? 'arguments (? = optional):' : 'no arguments', ...args].join('\n')
}

async function tools(f: Flags): Promise<void> {
  if (f.pos.length > 1) throw usage('tools [name]')
  const out = new Output(f)
  const list = await (await Mcp.open(f.str('server'))).tools()
  if (!f.pos.length) {
    return out.result(list.map((t) => `${t.name}: ${short(firstSentence(t.description ?? '')).slice(0, 110)}`).join('\n'), { tools: list.map((t) => t.name) })
  }
  const t = list.find((x) => x.name === f.pos[0])
  if (!t) throw new CliError(EXIT.NOT_FOUND, `no tool ${JSON.stringify(f.pos[0])}; inklingctl tools lists them`)
  out.result(describeTool(t), { tool: t })
}

async function call(f: Flags): Promise<void> {
  const [name, raw, ...more] = f.pos
  if (!name || more.length) throw usage("call <tool> '<json>' (or - for stdin); inklingctl tools <tool> shows its arguments")
  const out = new Output(f)
  let args: Record<string, unknown> = {}
  if (raw !== undefined) {
    const text = raw === '-' ? decodeUtf8(await readStdin('the arguments'), 'stdin') : raw
    let v: unknown
    try {
      v = JSON.parse(text)
    } catch (err) {
      throw usage(`the arguments are not valid JSON: ${(err as Error).message}`)
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw usage('the arguments must be a JSON object: {"name": value}')
    args = v as Record<string, unknown>
  }
  const fromFile = (flag: string, take: (b: Buffer, file: string) => string) => {
    for (const p of f.all(flag)) {
      const i = p.indexOf('=')
      if (i < 1) throw usage(`--${flag} takes argument=path, e.g. --${flag} ${flag === 'text' ? 'markdown=report.md' : 'base64=notes.zip'}`)
      args[p.slice(0, i)] = take(readInputFile(p.slice(i + 1)), p.slice(i + 1))
    }
  }
  fromFile('text', decodeUtf8)
  fromFile('base64', (b) => b.toString('base64'))
  answer(out, await (await Mcp.open(f.str('server'))).call(name, args))
}

// ---------------------------------------------------------------------------

export const AI_COMMANDS: Record<string, Command> = {
  find: { spec: { value: ['budget', 'workspace'] }, usage: 'find <words> [<other wording> …] [--budget <tokens>] [--workspace <name|id>]', run: find },
  read: { spec: { value: ['section', 'max-chars', 'workspace'], bool: ['outline', 'full'] }, usage: 'read <page> [--outline | --section "<§anchor> [<§anchor> …]" | --full] [--max-chars <n>]   (a long page: its outline first; "§a/*" = with all under it)', run: read },
  edit: {
    spec: { value: ['section', 'file', 'base', 'find', 'with', 'workspace'], multi: ['from'], bool: ['suggest'] },
    usage: 'edit <page> --section <§anchor> --find "<old>" --with "<new>" [--suggest]   (once in the section; --with "" removes it)\n       edit <page> --section <§anchor> --base <v> [--file <x.md>] [--suggest]   (the whole section; Markdown from stdin or --file)\n    --from <page | "page§anchor">, for each page you read for it: readers see whether it changed since',
    run: edit,
  },
  append: { spec: { value: ['section', 'file', 'workspace'], multi: ['from'], bool: ['suggest'] }, usage: 'append <page> [--section <§anchor> [--suggest] [--from <page>]] [--file <x.md>]   (Markdown from stdin or --file)', run: append },
  new: { spec: { value: ['parent', 'file', 'workspace'], bool: ['private', 'empty'] }, usage: 'new <title> [--parent <page>] [--file <x.md>] [--private] [--empty] [--workspace <name|id>]   (Markdown from stdin or --file)', run: newPage },
  rows: { spec: { value: ['where', 'sort', 'fields', 'limit', 'workspace', 'group-by', 'measure'], bool: ['csv', 'describe'] }, usage: "rows <database> [--where 'Status = Done'] [--sort 'Due desc'] [--fields 'Status,Due'] [--limit <n>] [--csv] [--describe]\n    counts instead of rows: rows <database> --group-by Status|'Due:month' [--measure 'sum Points'] [--where …]", run: rows },
  'add-rows': {
    spec: { value: ['template', 'workspace'], multi: ['map', 'from'], bool: ['dry-run', 'again', 'resend', 'skip-unknown'] },
    usage: 'add-rows <database> <file.csv|.tsv|.json|-> [--dry-run] [--map "Column=Property"] [--template <row template>] [--from <page>] [--again]\n    rows of an earlier run that got no answer, when the file has changed since: --resend or --skip-unknown',
    run: addRowsCommand,
  },
  upload: { spec: { value: ['page', 'section', 'name', 'workspace'], bool: ['attach-only'] }, usage: 'upload <file> [--page <page>] [--section <§anchor>] [--name <name>] [--attach-only]   (no --page: a new page named after the file)', run: upload },
  history: { spec: { value: ['workspace'], bool: ['all'] }, usage: 'history <page|row|database> [--all]   (a database or row: what each call changed, old and new values)', run: history },
  undo: { spec: { value: ['call', 'workspace'] }, usage: 'undo <row|database> [--call <id from history>]   (without --call: your newest call there; again = one further back)', run: undo },
  inbox: { spec: { value: ['ack', 'cursor', 'kinds', 'budget', 'workspace'] }, usage: 'inbox [--kinds mention,reply] [--cursor <c>] | inbox --ack <cursor | id,id>', run: inbox },
  changes: { spec: { value: ['since', 'wait', 'budget', 'workspace'] }, usage: 'changes [--since <cursor>] [--wait <seconds>] [--workspace <name|id>]', run: changes },
  tools: { spec: {}, usage: 'tools [<name>]', run: tools },
  call: { spec: { multi: ['text', 'base64'] }, usage: "call <tool> ['<json>' | -] [--text <argument>=<file>] [--base64 <argument>=<file>]", run: call },
  guide: {
    spec: {},
    usage: 'guide',
    run: async (f) => new Output(f).result(GUIDE.trimEnd()),
  },
  'install-skill': {
    spec: { bool: ['claude', 'agents', 'print', 'force'] },
    usage: 'install-skill --claude | --agents | --print [--force]   (~/.claude/skills/inklingctl/SKILL.md, or a part of ./AGENTS.md)',
    run: async (f) => {
      const on = (['claude', 'agents', 'print'] as const).filter((x) => f.bool(x))
      if (on.length !== 1) throw usage('pass one of --claude, --agents, --print')
      new Output(f).result(await installSkill(on[0], f.bool('force')))
    },
  },
}

export async function runAi(name: string, argv: string[]): Promise<void> {
  const c = AI_COMMANDS[name]
  try {
    await c.run(parseFlags(argv, c.spec))
  } catch (err) {
    if (err instanceof CliError) {
      if (err.code === 'USAGE' && !err.message.includes('\n')) err.message += `\nUsage: inklingctl ${c.usage}`
      // the server names the tool's argument; here it is an option
      if (/^workspaceId is required/.test(err.message)) err.message += c.spec.value?.includes('workspace') ? ' Here: --workspace "<name or id>".' : ''
    }
    throw err
  }
}
