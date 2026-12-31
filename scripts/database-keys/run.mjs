#!/usr/bin/env node
// No key pressed while someone works in a database shown inside a page may reach the page's text (docs/adr/2833-*).
// Presses each key in each place of the database, with each kind of selection left in the text before, as someone who
// may edit the database and as someone who may only read it, then types one more letter, and requires the page's
// document to be exactly what it was. Then the other way round: after a window opened from a table (properties, filter,
// automations, a row beside the page, a question, new database) is closed, a cell and the text take typing at once; and
// after the search or the commands are closed the keyboard is where it was (docs/adr/2946-*). It drives a running Inkling over HTTP and the browser only.
//
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core \
//   node scripts/database-keys/run.mjs --base http://127.0.0.1:3001 --email owner@example.com --password … \
//     --reader member@example.com --reader-password … [--only place,…,windows,leaving,back] [--selection none,…] [--keys q,…] [--show 1] [--jobs 4] [--engine chromium]
//
// Both accounts are members of the owner's first workspace. Playwright is not a dependency of this repository
// (docs/adr/0882-*). Use a throwaway server: the pages are not deleted.
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []))
const BASE = args.base ?? 'http://127.0.0.1:3001'
if (!args.email || !args.password || !args.reader) {
  console.error('usage: run.mjs --base URL --email E --password P --reader E2 --reader-password P2')
  process.exit(2)
}
const pwDir = process.env.PLAYWRIGHT_CORE
const pw = await import(pwDir ? pathToFileURL(path.join(pwDir, 'index.mjs')).href : 'playwright-core').catch(() => {
  console.error('playwright-core not found: set PLAYWRIGHT_CORE to its directory')
  process.exit(2)
})
const engine = args.engine ?? 'chromium'
const browser = await pw[engine].launch()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function person(email, password) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, locale: 'en-US', serviceWorkers: 'block', ...(engine === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) })
  await ctx.addInitScript(() => localStorage.setItem('inkling-locale', 'en'))
  const r = await ctx.request.post(`${BASE}/api/auth/login`, { data: { email, password } })
  if (!r.ok()) throw new Error(`login ${email}: ${r.status()}`)
  await ctx.request.patch(`${BASE}/api/me/onboarding`, { data: { introSeen: true, dismissed: true } })
  return ctx
}
const owner = await person(args.email, args.password)
const reader = await person(args.reader, args['reader-password'] ?? args.password)
const api = async (method, p, data) => {
  for (let tries = 0; ; tries++) {
    const r = await owner.request.fetch(`${BASE}/api${p}`, { method, ...(data ? { data } : {}) })
    const t = await r.text()
    if (r.ok()) return t ? JSON.parse(t) : {}
    if (r.status() !== 429 || tries > 20) throw new Error(`${method} ${p} ${r.status()} ${t}`)
    await sleep(5000)
  }
}
const ws = (await api('GET', '/workspaces')).workspaces[0].id

const KEYS = args.keys?.split(',') ?? [
  'q', 'ime', 'Space', '/', 'Enter', 'Shift+Enter', 'Backspace', 'Delete', 'ArrowDown', 'Home',
  'ControlOrMeta+z', 'ControlOrMeta+Shift+z', 'ControlOrMeta+x', 'ControlOrMeta+v', 'ControlOrMeta+a', 'ControlOrMeta+b',
  'ControlOrMeta+d', 'ControlOrMeta+l', 'ControlOrMeta+Shift+ArrowUp', 'ControlOrMeta+Alt+1', 'Tab', 'Escape',
]
/** After these the person may be back in the text on purpose: nothing more is typed. */
const LEAVES = new Set(['Tab', 'Escape', 'Enter', 'Shift+Enter'])

const block = (p) => p.locator('[data-dbview-block]').first()
const cell = (p, r, c) => block(p).locator(`[data-cell="${r}:${c}"]`)
/** A press on the right edge of a cell, beside what stands in it, in the first row that is in sight and not under the text's toolbar. */
const edge = async (p, c) => {
  const at = await block(p).evaluate((b, c) => {
    for (const el of b.querySelectorAll(`[data-cell$=":${c}"]`)) {
      const box = el.getBoundingClientRect()
      if (!el.dataset.cell.startsWith('0:') && el.contains(document.elementFromPoint(box.right - 5, box.top + 5))) return { x: box.right - 5, y: box.top + 5 }
    }
    return null
  }, c)
  if (!at) throw new Error('no cell in reach')
  await p.mouse.click(at.x, at.y)
}
const openRow = async (p) => {
  await cell(p, 1, 0).hover()
  await cell(p, 1, 0).locator('button', { hasText: /^Open$/ }).click()
  await p.locator('[data-testid=row-peek] [data-page-title]').waitFor()
  await p.locator('[data-testid=row-peek] dl').waitFor()
}
const closePeek = async (p) => {
  if (!(await inPeek(p))) return
  await p.locator('[data-testid=row-peek]').getByLabel('Close', { exact: true }).click()
  await p.locator('[data-testid=row-peek]').waitFor({ state: 'detached' })
}
const inPeek = (p) => p.locator('[data-testid=row-peek]').count()
// columns: 0 title, 1 Status (select), 2 Done (checkbox), 3 Note (text)
const PLACES = {
  'choice cell': { go: async (p, edits) => { await edge(p, 1); if (edits) await p.keyboard.press('Escape') }, read: true },
  'tick cell': { go: (p) => edge(p, 2), read: true },
  'text cell': { go: (p) => edge(p, 3), read: true },
  'title being typed': { go: async (p) => { await cell(p, 2, 0).locator('[data-cell-edit]').click(); await cell(p, 2, 0).locator('input').waitFor() } },
  'new row': { go: async (p) => { await block(p).locator('[data-new-row]').click(); await block(p).locator('input[data-cell-input]').waitFor() } },
  'open list': { go: async (p) => { await edge(p, 1); await p.locator('[data-cell-popup]').waitFor() } },
  'row beside: title': { go: async (p) => { if (!(await inPeek(p))) await openRow(p); await p.locator('[data-testid=row-peek] [data-page-title]').click() }, read: true },
  'row beside: property': { go: async (p) => { if (!(await inPeek(p))) await openRow(p); await p.locator('[data-testid=row-peek] dd').last().click() }, read: true },
  'row deleted': {
    go: async (p) => {
      await cell(p, 1, 0).hover()
      await cell(p, 1, 0).getByLabel('Row menu').click()
      await p.locator('.nd-pop').getByText('Delete', { exact: true }).click()
      await p.getByRole('dialog').getByText('Delete', { exact: true }).click()
      await sleep(250)
    },
  },
  'card moved': {
    board: true,
    go: async (p) => {
      const lanes = await block(p).locator('[data-card-id]').evaluateAll((all) => {
        const cards = all.map((e) => [e, e.getBoundingClientRect()]).filter(([e, r]) => e.contains(document.elementFromPoint(r.x + 30, r.y + 12))).map(([, r]) => ({ x: r.x, y: r.y, w: r.width }))
        return [cards[0], cards.find((c) => c.x > cards[0].x + 40) ?? { ...cards[0], x: cards[0].x + cards[0].w + 24 }]
      })
      await p.mouse.move(lanes[0].x + 30, lanes[0].y + 12)
      await p.mouse.down()
      // a row that an earlier Enter opened may come late, over the card: that is not a card moved
      const held = await p.evaluate(() => !!document.querySelector('[data-card-id]:active') && !document.querySelector('[data-testid=row-peek]'))
      if (!held) {
        await p.mouse.up()
        throw new Error('no card under the pointer')
      }
      await p.mouse.move(lanes[0].x + 45, lanes[0].y + 16, { steps: 4 })
      await p.mouse.move(lanes[1].x + 40, lanes[1].y + 20, { steps: 8 })
      await sleep(60)
      await p.mouse.up()
      await sleep(250)
    },
  },
}
const SELECTIONS = {
  none: async (p) => p.locator('.ProseMirror p', { hasText: 'Last words' }).first().click(),
  all: async (p) => {
    await p.locator('.ProseMirror p', { hasText: 'First words' }).first().click()
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.press('ControlOrMeta+a')
  },
  part: async (p) => {
    const a = await p.locator('.ProseMirror p', { hasText: 'First words' }).first().boundingBox()
    const b = await p.locator('.ProseMirror p', { hasText: 'Last words' }).first().boundingBox()
    await p.mouse.move(a.x + 3, a.y + 8)
    await p.mouse.down()
    await p.mouse.move(b.x + 60, b.y + 8, { steps: 6 })
    await p.mouse.up()
  },
}

const options = ['To do', 'Doing', 'Done'].map((name, i) => ({ id: `o${i}`, name, color: 'blue' }))
const FIELDS = [{ id: 'st', name: 'Status', type: 'select', options }, { id: 'ck', name: 'Done', type: 'checkbox' }, { id: 'nt', name: 'Note', type: 'text' }]
/** page → the database in it */
const tables = new Map()
async function makePage(name, { board, locked, twice }) {
  const { page: db } = await api('POST', '/pages', { workspaceId: ws, kind: 'collection', title: `database-keys: ${name}` })
  await api('PUT', `/pages/${db.id}/collection/fields`, { fields: FIELDS })
  await api('POST', `/pages/${db.id}/collection/rows/batch`, { rows: Array.from({ length: twice || name.endsWith(', the other') ? 4 : 34 }, (_, i) => ({ title: `Row ${i + 1}`, props: { st: `o${i % 3}`, nt: `note ${i + 1}` } })) })
  const view = board ? (await api('POST', `/pages/${db.id}/collection/views`, { name: 'Board', type: 'board', config: { groupByFieldId: 'st' } })).view.id : ''
  // another table of its own, under the first
  const other = twice ? await makePage(`${name}, the other`, {}) : null
  if (locked) await api('PUT', `/pages/${db.id}/lock`, { locked: true, people: 'editors', editorIds: [] })
  const { page } = await api('POST', '/pages', { workspaceId: ws, kind: 'doc', title: `database-keys: ${name}` })
  await api('POST', `/pages/${page.id}/content`, { mode: 'replace', markdown: `First words\n\nMore **words**\n\n<!-- inkling:pageEmbed ${JSON.stringify({ pageId: db.id, viewId: view })} -->\n\n${other ? `<!-- inkling:pageEmbed ${JSON.stringify({ pageId: tables.get(other), viewId: '' })} -->\n\n` : ''}Last words of the page` })
  tables.set(page.id, db.id)
  return page.id
}

const doc = (p) => p.evaluate(() => JSON.stringify(document.querySelector('.ProseMirror').editor.state.doc.toJSON()))
const text = (json) => JSON.stringify(JSON.parse(json), (k, v) => (k === 'attrs' ? undefined : v)).replace(/"(type|content|marks)":|[{}"\[\]]/g, '').slice(0, 400)
async function press(p, key) {
  if (key !== 'ime') return p.keyboard.press(key)
  if (engine !== 'chromium') return p.keyboard.insertText('한')
  // a syllable under composition: these events cannot be cancelled, so only where they go helps
  const cdp = await p.context().newCDPSession(p)
  await cdp.send('Input.imeSetComposition', { text: '하', selectionStart: 1, selectionEnd: 1 })
  await cdp.send('Input.imeSetComposition', { text: '한', selectionStart: 1, selectionEnd: 1 })
  await cdp.send('Input.insertText', { text: '한' })
  await cdp.detach()
}

let count = 0
const failures = []
async function run(placeName, edits, selection) {
  const place = PLACES[placeName]
  const label = `${placeName}, ${edits ? 'may edit' : 'may only read'}, ${selection} selected`
  let id = await makePage(label, { board: place.board, locked: !edits })
  const p = await (edits ? owner : reader).newPage()
  p.setDefaultTimeout(45000)
  // with --show, what led to a change
  if (args.show) await p.addInitScript(() => {
    window.trace = []
    const name = (n) => (n?.closest?.('[data-testid=row-peek]') ? 'panel ' : n?.closest?.('[data-dbview-block]') ? 'table ' : '') + (n?.tagName ?? n?.nodeName) + '.' + String(n?.className ?? '').slice(0, 30)
    for (const type of ['mousedown', 'mouseup', 'focusin', 'keydown', 'beforeinput', 'dragstart', 'drop']) {
      window.addEventListener(type, (e) => { trace.push(`${Math.round(performance.now())} ${type} ${e.key ?? e.inputType ?? ''} ${name(e.target)}`); trace.splice(0, trace.length - 40) }, true)
    }
  })
  // a server that asks to slow down leaves the page half loaded
  let limited = false
  p.on('response', (r) => { if (r.status() === 429) limited = true })
  const load = async (tries = 4) => {
    try {
      if (limited) await sleep(20_000)
      limited = false
      await open()
      if (limited) throw new Error('the server asked to slow down')
    } catch (e) {
      if (tries < 2) throw e
      await load(tries - 1)
    }
  }
  const open = async () => {
    await p.goto(`${BASE}/w/${ws}/p/${id}`)
    await p.locator('.ProseMirror').first().waitFor()
    await block(p).locator(place.board ? '[data-card-id]' : '[data-cell="1:1"]').first().waitFor()
    await block(p).hover()
    await sleep(500)
    // something the browser could take back
    await p.locator('.ProseMirror p', { hasText: 'Last words' }).first().click()
    await p.keyboard.press('End')
    await p.keyboard.type(' typed')
    await sleep(600)
    if (engine === 'chromium') await p.evaluate(() => navigator.clipboard.writeText('PASTED'))
  }
  await load()
  const attempt = async (key) => {
    if (!placeName.startsWith('row beside')) await closePeek(p)
    if (!(await inPeek(p))) await SELECTIONS[selection](p)
    const before = await doc(p)
    await place.go(p, edits)
    await sleep(60)
    await press(p, key)
    if (!LEAVES.has(key)) {
      await sleep(30)
      await p.keyboard.press('w')
      await p.keyboard.press('Backspace')
      await p.keyboard.press('ControlOrMeta+z')
    }
    await sleep(120)
    const now = await doc(p)
    if (args.show && now !== before) console.log(`  was ${text(before)}\n  is  ${text(now)}\n  ${(await p.evaluate(() => trace)).join('\n  ')}`)
    return now === before
  }
  for (const key of KEYS) {
    const name = `${label}: ${key}`
    let same = null
    let error
    // getting to the place may fail on a busy machine; what the key did to the page never gets a second try
    for (let tries = 0; same === null && tries < 3; tries++) {
      same = await attempt(key).catch((e) => ((error = e), null))
      if (same === null) await load()
    }
    count++
    if (!same) {
      failures.push(name)
      console.log(`FAIL ${name}${same === null ? `: not tried, ${String(error.message).split('\n')[0]}` : ''}`)
      // its table may be gone
      id = await makePage(label, { board: place.board, locked: !edits })
      await load()
      continue
    }
    // a list or a field still open is closed; the panel stays for the next key
    if (!(await inPeek(p))) await p.keyboard.press('Escape')
    await sleep(30)
  }
  await p.close()
}

// ---- after a window: opened from a table and closed again, the table and the text take what is typed at once ----
const bar = (p) => p.locator('.nd-db-bar')
const menuItem = (p, name) => p.locator('.nd-menu button, .nd-pop button').filter({ hasText: name }).filter({ visible: true }).first()
const WINDOWS = {
  // on the database's own page, where the text is its title
  properties: { open: async (p) => { await bar(p).getByRole('button', { name: 'Properties', exact: true }).click(); await menuItem(p, 'Add or edit properties').click(); await p.getByRole('dialog').waitFor() }, box: '[role=dialog]' },
  'sort and filter': { open: async (p) => { await bar(p).getByRole('button', { name: /filter/i }).first().click(); await p.locator('.nd-pop').first().waitFor() }, box: '.nd-pop' },
  automations: { open: async (p) => { await bar(p).getByRole('button', { name: 'More', exact: true }).click(); await p.locator('[data-open-automations]').click(); await p.getByRole('dialog').waitFor() }, box: '[role=dialog]' },
  // beside the text of a page
  'row beside': { inPage: true, open: openRow, box: '[data-testid=row-peek]' },
  'delete, then no': { inPage: true, open: async (p) => { await cell(p, 1, 0).hover(); await cell(p, 1, 0).getByLabel('Row menu').click(); await menuItem(p, 'Delete').click(); await p.getByRole('dialog').getByText('Delete', { exact: true }).waitFor() }, box: '[role=dialog]' },
  'new database': { inPage: true, open: async (p) => { await p.keyboard.press('ControlOrMeta+p'); await p.keyboard.type('New database'); await p.getByRole('dialog').getByText('New database').first().waitFor(); await sleep(400); await p.keyboard.press('Enter'); await p.getByTestId('new-database').waitFor() }, box: '[data-testid=new-database]' },
}
const grid = async (p) => (await block(p).count()) ? block(p) : p.locator('main, body').first()
async function runWindow(windowName) {
  const w = WINDOWS[windowName]
  const id = await makePage(`after ${windowName}`, {})
  const p = await owner.newPage()
  p.setDefaultTimeout(45000)
  const open = async () => {
    await p.goto(`${BASE}/w/${ws}/p/${w.inPage ? id : tables.get(id)}`)
    await p.locator('[data-cell="1:3"]').first().waitFor()
    if (w.inPage) await block(p).hover()
    await sleep(500)
  }
  let n = 0
  const typeInCell = async () => {
    const at = (await grid(p)).locator('[data-cell="2:3"]')
    await at.click()
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.type(`cell ${++n}`)
    await p.keyboard.press('Enter')
    await sleep(150)
    return (await at.innerText()).includes(`cell ${n}`)
  }
  const typeInText = async () => {
    const said = ` text ${++n}`
    const at = w.inPage ? p.locator('.ProseMirror p', { hasText: 'Last words' }).first() : p.locator('[data-page-title]')
    await at.click()
    await p.keyboard.type(said)
    await sleep(150)
    return (w.inPage ? await at.innerText() : await at.inputValue()).includes(said)
  }
  for (const from of ['cell', 'text']) {
    for (const by of ['Escape', 'press outside']) {
      for (const [first, second] of [[typeInCell, typeInText], [typeInText, typeInCell]]) {
        const name = `after a window, ${windowName}, opened from the ${from}, closed by ${by}, ${first === typeInCell ? 'cell' : 'text'} first`
        let ok = null
        let error
        for (let tries = 0; ok === null && tries < 3; tries++) {
          try {
            await open()
            await (from === 'cell' ? typeInCell() : typeInText())
            await w.open(p)
            const box = p.locator(w.box).filter({ visible: true })
            // Escape closes a list in the window first
            if (by === 'Escape') for (let i = 0; i < 4 && (await box.count()); i++) { await p.keyboard.press('Escape'); await sleep(60) }
            else await p.mouse.click(4, 990)
            await box.first().waitFor({ state: 'detached' })
          } catch (e) {
            error = e
            continue
          }
          // at once: what the window held back has to be free already
          ok = await (async () => (await first()) && (await second()) && (await first()))().catch((e) => ((error = e), false))
        }
        count++
        if (!ok) {
          failures.push(name)
          console.log(`FAIL ${name}${error ? `: ${String(error.message).split('\n')[0]}` : ''}`)
          if (args.shots) await p.screenshot({ path: `${args.shots}/window-${failures.length}.png` })
        }
      }
    }
  }
  await p.close()
}

// ---- the other way round: whoever leaves the table with a press writes where they pressed ----
// Something in the table is still open or on its way (a field not saved yet, a list, a menu, a slow save). One press
// elsewhere, and at once five letters, Backspace twice, ⌘Z: all of it belongs to the new place, none to the cell.
const NOTE = 3
const field = async (p, r, c, said) => {
  const at = cell(p, r, c)
  await (c ? at : at.locator('[data-cell-edit]')).click()
  await at.locator('input').waitFor()
  await p.keyboard.press('ControlOrMeta+a')
  await p.keyboard.type(said)
}
/** … --from 'a name; …' --to 'a name; …' for some of them */
const FROM = {
  'a changed field': { go: (p, said) => field(p, 1, NOTE, said), saves: 'nt' },
  'a changed title': { go: (p, said) => field(p, 1, 0, said), saves: 'title' },
  'a changed field, saved slowly': { go: (p, said) => field(p, 1, NOTE, said), saves: 'nt', slow: true },
  'a field only opened': { go: async (p) => { await cell(p, 1, NOTE).click(); await cell(p, 1, NOTE).locator('input').waitFor() } },
  'an open list': { go: async (p) => { await cell(p, 1, 1).click(); await p.locator('[data-cell-popup]').waitFor() } },
  'an open row menu': { go: async (p) => { await cell(p, 1, 0).hover(); await cell(p, 1, 0).getByLabel('Row menu').click(); await p.locator('.nd-pop').getByText('Delete', { exact: true }).waitFor() } },
  'a new row on its way': { go: async (p) => void (await block(p).locator('[data-new-row]').click()), slow: true },
}
const TO = {
  text: { at: (p) => p.locator('.ProseMirror p', { hasText: 'Last words' }).first(), read: (l) => l.innerText() },
  'the page title': { at: (p) => p.locator('[data-page-title]').first(), read: (l) => l.inputValue() },
  'another table': { at: (p) => p.locator('[data-dbview-block]').nth(1).locator(`[data-cell="1:${NOTE}"]`), read: async (l) => ((await l.locator('input').count()) ? l.locator('input').inputValue() : l.innerText()) },
  'a comment': {
    open: async (p) => {
      if (!(await p.getByText('Comment on current block').count())) await p.getByLabel('Toggle panel').click()
      await p.locator('.ProseMirror p', { hasText: 'First words' }).first().click()
      await p.getByText('Comment on current block').click()
      await p.locator('[data-comment-compose] textarea').first().waitFor()
    },
    at: (p) => p.locator('[data-comment-compose] textarea').first(),
    read: (l) => l.inputValue(),
  },
  'the share window': { press: (p) => p.getByLabel('Share', { exact: true }).first().click(), at: (p) => p.getByRole('dialog').locator('input:not([type=checkbox], [type=radio])').first(), read: (l) => l.inputValue(), close: (p) => p.keyboard.press('Escape') },
  'a canvas': { canvas: true },
}
async function runLeaving(fromName, toName) {
  const [from, to] = [FROM[fromName], TO[toName]]
  const name = `leaving ${fromName} for ${toName}`
  const p = await owner.newPage()
  p.setDefaultTimeout(45000)
  let error
  let wrong = null
  let limited = false
  p.on('response', (r) => { if (r.status() === 429) limited = true })
  for (let tries = 0; wrong === null && tries < 4; tries++) {
    limited = false
    try {
      const id = await makePage(name, { twice: true })
      const db = tables.get(id)
      const canvas = to.canvas ? (await api('POST', '/pages', { workspaceId: ws, kind: 'canvas', title: name })).page.id : null
      await p.goto(`${BASE}/w/${ws}/p/${id}`)
      await p.locator('[data-dbview-block]').nth(1).locator('[data-cell="1:1"]').waitFor()
      await to.open?.(p)
      await p.locator('[data-dbview-block]').nth(1).hover()
      await block(p).hover()
      await sleep(600)
      if (from.slow) await p.route(/\/api\/pages\/.*(props|rows)$/, async (r) => { if (r.request().method() !== 'GET') await sleep(500); await r.continue() })
      const rows = async () => (await api('GET', `/pages/${db}/collection`)).rows.filter((r) => r.title).map((r) => `${r.title}|${r.props.nt}|${r.props.st}`)
      const was = await rows()
      const page = await doc(p)
      await from.go(p, 'KEEP')
      let at
      if (to.canvas) {
        await p.evaluate((u) => { history.pushState({}, '', u); dispatchEvent(new PopStateEvent('popstate')) }, `/w/${ws}/p/${canvas}`)
        await p.locator('.react-flow__pane').waitFor()
        await sleep(800)
        await p.getByRole('toolbar').getByText('Text', { exact: true }).click()
        await sleep(400)
        await p.locator('.react-flow__node').first().dblclick()
        await p.locator('.react-flow__node textarea').waitFor()
        at = p.locator('.react-flow__node').first()
      } else {
        if (to.press) await to.press(p)
        at = to.at(p)
        await at.click()
      }
      const read = () => (to.canvas ? at.locator('textarea').inputValue() : to.read(at))
      await p.keyboard.type('vwxyz')
      const five = await read()
      await p.keyboard.press('Backspace')
      await p.keyboard.press('Backspace')
      const three = await read()
      if (to.canvas) {
        // the canvas's own undo, with nothing in it focused
        const pane = await p.locator('.react-flow__pane').boundingBox()
        await p.mouse.click(pane.x + 80, pane.y + 420)
        await sleep(600)
      }
      const before = to.canvas ? await p.locator('.react-flow__viewport').innerHTML() : three
      await p.keyboard.press('ControlOrMeta+z')
      await sleep(to.canvas ? 500 : 60)
      const undone = to.canvas ? await p.locator('.react-flow__viewport').innerHTML() : await read()
      wrong = []
      if (!five.includes('vwxyz')) wrong.push(`the letters went elsewhere (${five})`)
      else if (three !== five.replace('vwxyz', 'vwx')) wrong.push(`Backspace went elsewhere (${three})`)
      if (undone === before) wrong.push('⌘Z did nothing')
      if (to.close) await to.close(p)
      await sleep(from.slow ? 1400 : 900)
      const want = was.map((r, i) => (i !== 1 || !from.saves ? r : from.saves === 'title' ? r.replace(/^[^|]*/, 'KEEP') : r.replace(/\|[^|]*\|/, '|KEEP|')))
      let got = await rows()
      for (let i = 0; i < 10 && JSON.stringify(got) !== JSON.stringify(want); i++) { await sleep(500); got = await rows() }
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`the cells changed: ${got[1]}`)
      if (toName !== 'text' && !to.canvas && (await doc(p)) !== page) wrong.push('the text changed')
      if (wrong.length && limited) throw new Error('the server asked to slow down')
    } catch (e) {
      error = e
      wrong = null
      if (limited) await sleep(20_000)
    }
    await p.unroute(/\/api\/pages\/.*(props|rows)$/).catch(() => {})
  }
  count++
  if (wrong === null || wrong.length) {
    failures.push(name)
    console.log(`FAIL ${name}: ${wrong ? wrong.join('; ') : `not tried, ${String(error.message).split('\n')[0]}`}`)
    if (args.shots) await p.screenshot({ path: `${args.shots}/leaving-${failures.length}.png` }).catch(() => {})
  }
  await p.close()
}

// ---- the way back: the search and the commands give the keyboard back, to the letter ----
const SEARCHES = { search: 'ControlOrMeta+k', 'go to page': 'ControlOrMeta+o', commands: 'ControlOrMeta+p' }
const inWindow = (p) => p.getByRole('dialog').locator('input')
const focused = (p) => p.evaluate(() => document.activeElement?.dataset?.cell ?? document.activeElement?.tagName)
/** … --name 'part of a name' for some of these. Types six letters and stands before the last two; after the window, Backspace twice and an X. */
const midWord = async (p) => { await p.keyboard.type('abcdef'); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowLeft') }
const goOn = async (p) => { await p.keyboard.press('Backspace'); await p.keyboard.press('Backspace'); await p.keyboard.press('X') }
const typed = (c) => ({
  go: async (p) => { await field(p, 1, c, ''); await midWord(p) },
  then: async (p) => {
    await goOn(p)
    const said = await cell(p, 1, c).locator('input').inputValue()
    await p.keyboard.press('Enter')
    await sleep(200)
    return said === 'abXef' && (await cell(p, 1, c).innerText()).includes('abXef') ? '' : `the field has ${said}`
  },
  cells: true,
})
const STOOD = {
  'a field being typed in': typed(NOTE),
  'a title being typed': typed(0),
  'a chosen cell': {
    go: async (p) => { await field(p, 1, NOTE, 'note 2'); await p.keyboard.press('Enter'); await p.waitForFunction(() => document.activeElement?.dataset?.cell === '2:3') },
    then: async (p) => {
      const at = await focused(p)
      await p.keyboard.press('ArrowDown')
      await sleep(100)
      const next = await focused(p)
      return at === '2:3' && next === '3:3' ? '' : `the focus was on ${at}, then ${next}`
    },
  },
  'the text': {
    go: async (p) => { await p.locator('.ProseMirror p', { hasText: 'Last words' }).first().click(); await midWord(p) },
    then: async (p) => { await goOn(p); await sleep(100); return (await doc(p)).includes('abXef') ? '' : `the text is ${text(await doc(p))}` },
    text: true,
  },
  'the page title': {
    go: async (p) => { await p.locator('[data-page-title]').first().click(); await midWord(p) },
    then: async (p) => { await goOn(p); const said = await p.locator('[data-page-title]').first().inputValue(); return said.includes('abXef') ? '' : `the title is ${said}` },
  },
}
async function runBack(name, steps) {
  if (args.name && !name.includes(args.name)) return
  const p = await owner.newPage()
  p.setDefaultTimeout(45000)
  let wrong = null
  let error
  for (let tries = 0; wrong === null && tries < 3; tries++) {
    try {
      const id = await makePage(name, { twice: true })
      await p.goto(`${BASE}/w/${ws}/p/${id}`)
      await block(p).locator('[data-cell="1:1"]').waitFor()
      await block(p).hover()
      await sleep(600)
      const rows = async () => JSON.stringify((await api('GET', `/pages/${tables.get(id)}/collection`)).rows.map((r) => [r.title, r.props.nt, r.props.st]))
      wrong = await steps(p, { id, rows })
    } catch (e) {
      error = e
      await sleep(5000)
    }
  }
  count++
  if (wrong !== '') {
    failures.push(name)
    console.log(`FAIL ${name}: ${wrong ?? `not tried, ${String(error.message).split('\n')[0]}`}`)
    if (args.shots) await p.screenshot({ path: `${args.shots}/back-${failures.length}.png` }).catch(() => {})
  }
  await p.close()
}
const BACK = [
  ...Object.entries(STOOD).flatMap(([from, stood]) =>
    Object.entries(SEARCHES).flatMap(([window, key]) =>
      ['Escape', 'press outside'].map((by) => () =>
        runBack(`back from the ${window} to ${from}, closed by ${by}`, async (p, { rows }) => {
          const was = await rows()
          await stood.go(p)
          const page = await doc(p)
          await p.keyboard.press(key)
          await inWindow(p).waitFor()
          await p.waitForFunction(() => document.activeElement?.closest('[role=dialog]'))
          await p.keyboard.type('zz')
          if (by === 'Escape') await p.keyboard.press('Escape')
          else await p.mouse.click(4, 990)
          await p.getByRole('dialog').waitFor({ state: 'detached' })
          await sleep(60)
          const wrong = await stood.then(p)
          if (wrong) return wrong
          if (!stood.text && (await doc(p)) !== page) return 'the text changed'
          await sleep(500)
          return stood.cells || (await rows()) === was ? '' : `the cells changed: ${await rows()}`
        }),
      ),
    ),
  ),
  // whoever went to another page is there, not in the cell they left
  ...Object.entries(SEARCHES).map(([window, key]) => () =>
    runBack(`another page chosen in the ${window}`, async (p, { id, rows }) => {
      const title = `elsewhere ${window} ${Date.now()}`
      const { page: other } = await api('POST', '/pages', { workspaceId: ws, kind: 'doc', title })
      await p.reload()
      await block(p).locator('[data-cell="1:1"]').waitFor()
      await sleep(600)
      const was = await rows()
      await cell(p, 1, NOTE).click()
      await cell(p, 1, NOTE).locator('input').waitFor()
      await p.keyboard.press(key)
      await inWindow(p).waitFor()
      await p.waitForFunction(() => document.activeElement?.closest('[role=dialog]'))
      await p.keyboard.type(title)
      await p.getByRole('dialog').getByRole('option').filter({ hasText: title }).first().waitFor()
      await sleep(400)
      await p.keyboard.press('Enter')
      await p.waitForURL((u) => u.pathname.includes(other.id))
      const at = await p.evaluate(() => !!document.activeElement?.closest('[data-cell]'))
      await p.keyboard.press('Backspace')
      await p.keyboard.press('Backspace')
      await sleep(700)
      return at ? 'the focus went to a cell' : (await rows()) === was ? '' : `the cells of ${id} changed`
    }),
  ),
  // "delete this row?", then no: on the cell again, which the next Backspace does not empty
  ...['Cancel', 'Escape', 'press outside', 'the menu only'].map((by) => () =>
    runBack(`a row not deleted after all, by ${by}`, async (p, { rows }) => {
      const was = await rows()
      await cell(p, 1, 0).hover()
      await cell(p, 1, 0).getByLabel('Row menu').click()
      await menuItem(p, 'Delete').waitFor()
      if (by === 'the menu only') await p.keyboard.press('Escape')
      else {
        await menuItem(p, 'Delete').click()
        const ask = p.getByRole('dialog')
        await ask.getByText('Delete', { exact: true }).waitFor()
        if (by === 'Cancel') await ask.getByText('Cancel', { exact: true }).click()
        else if (by === 'Escape') await p.keyboard.press('Escape')
        else await p.mouse.click(4, 990)
        await ask.waitFor({ state: 'detached' })
      }
      await sleep(60)
      const at = await focused(p)
      await p.keyboard.press('Backspace')
      await p.keyboard.press('Delete')
      await sleep(700)
      if ((await rows()) !== was) return `the cells changed: ${await rows()}`
      if (by === 'press outside') return ''
      if (at !== '1:0') return `the focus was on ${at}`
      // chosen again by a step, the key does what it always did
      await p.keyboard.press('ArrowDown')
      await p.keyboard.press('ArrowUp')
      await sleep(100)
      await p.keyboard.press('Backspace')
      for (let i = 0; i < 20 && (await rows()) === was; i++) await sleep(500)
      return (await rows()) === was ? 'the key empties nothing any more' : ''
    }),
  ),
]

const only = args.only?.split(',')
const among = (list) => (n) => !list || list.split('; ').includes(n)
const sels = (args.selection ?? 'none,all,part').split(',')
const work = Object.keys(PLACES)
  .filter((n) => !only || only.includes(n))
  .flatMap((n) => [true, false].filter((edits) => edits || PLACES[n].read).flatMap((edits) => sels.map((s) => () => run(n, edits, s))))
  .concat(only && !only.includes('windows') ? [] : Object.keys(WINDOWS).map((n) => () => runWindow(n)))
  .concat(only && !only.includes('leaving') ? [] : Object.keys(FROM).filter(among(args.from)).flatMap((f) => Object.keys(TO).filter(among(args.to)).map((t) => () => runLeaving(f, t))))
  .concat(only && !only.includes('back') ? [] : BACK)
await Promise.all(
  Array.from({ length: Number(args.jobs ?? 4) }, async () => {
    for (let w = work.shift(); w; w = work.shift()) await w()
  }),
)
console.log(`${count - failures.length} of ${count} as they should be`)
await browser.close()
process.exit(failures.length ? 1 : 0)
