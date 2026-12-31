#!/usr/bin/env node
// Ink on a row page is stored by its distance from the top of the text column (ink/InkLayer.tsx), and the
// properties stand between the title and the body: when a property line gets one pixel taller, every stroke
// already drawn on every row sits one pixel off. This measures, in a browser, where the body starts under the
// title and compares it with the numbers written below. A change that needs other numbers moves people's ink.
//
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core \
//   node scripts/row-page-head/run.mjs --base http://127.0.0.1:3001 --email a@example.com --password …
//
// Add --print to only see the numbers (to measure another build: point --base at it). Playwright is not a
// dependency of this repository (docs/adr/0882-*). Use a throwaway server: the script makes four databases and
// does not delete them.
import { pathToFileURL } from 'node:url'
import path from 'node:path'

/** Pixels from the top of the title to the top of the body: [as opened, with "show more" open]. Measured in 0.29. */
const EXPECTED = {
  'phone, none': [43, 43],
  'phone, three': [166, 166],
  'phone, ten': [258, 418],
  'phone, ten, empty': [258, 418],
  'phone, tags on two lines': [310, 310],
  'desktop, none': [53, 53],
  'desktop, three': [176, 176],
  'desktop, ten': [268, 428],
  'desktop, ten, empty': [268, 428],
  'desktop, tags on two lines': [200, 200],
}

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') ? '' : (all[i + 1] ?? '')]] : acc), []),
)
const BASE = args.base ?? 'http://127.0.0.1:3001'
if (!args.email || !args.password) {
  console.error('usage: run.mjs --base URL --email E --password P [--print]')
  process.exit(2)
}
const pwDir = process.env.PLAYWRIGHT_CORE
const pw = await import(pwDir ? pathToFileURL(path.join(pwDir, 'index.mjs')).href : 'playwright-core').catch(() => {
  console.error('playwright-core not found: set PLAYWRIGHT_CORE to its directory')
  process.exit(2)
})

const browser = await pw.chromium.launch()
const login = async (options) => {
  const ctx = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block', ...options })
  const r = await ctx.request.post(`${BASE}/api/auth/login`, { data: { email: args.email, password: args.password } })
  if (!r.ok()) throw new Error(`login ${r.status()}`)
  return ctx
}
const maker = await login({})
const api = async (method, p, data) => {
  const r = await maker.request.fetch(`${BASE}/api${p}`, { method, ...(data ? { data } : {}) })
  if (!r.ok()) throw new Error(`${method} ${p} ${r.status()} ${await r.text()}`)
  return r.json()
}
const ws = (await api('GET', '/workspaces')).workspaces[0].id

const options = ['Design', 'Print production', 'Communication', 'Venue', 'Documents', 'Photography', 'Transport and insurance', 'Invitations', 'Opening night', 'Volunteers', 'Take-down', 'Press'].map((name, i) => ({ id: `o${i}`, name, color: 'blue' }))
const F = {
  status: { id: 'st', name: 'Status', type: 'select', options },
  date: { id: 'dt', name: 'Due', type: 'date' },
  number: { id: 'nu', name: 'Budget', type: 'number' },
  person: { id: 'pp', name: 'Owner', type: 'person' },
  tags: { id: 'tg', name: 'Tags', type: 'multiSelect', options },
  check: { id: 'ck', name: 'Checked', type: 'checkbox' },
  text: { id: 'nt', name: 'Notes', type: 'text' },
  url: { id: 'ur', name: 'Link', type: 'url' },
  email: { id: 'em', name: 'Mail', type: 'email' },
  phone: { id: 'ph', name: 'Phone', type: 'phone' },
}
const three = { st: 'o1', dt: '2027-01-03', nu: 120000 }
const ten = { ...three, tg: ['o0'], ck: true, nt: 'Answer by Friday', ur: 'https://example.com/plan', em: 'a@example.com', ph: '010-0000-0000' }
const CASES = {
  none: [[], {}],
  three: [[F.status, F.date, F.number], three],
  ten: [Object.values(F), ten],
  'ten, empty': [Object.values(F), {}],
  'tags on two lines': [[F.status, F.tags, F.number], { ...three, tg: options.map((o) => o.id) }],
}
const rows = {}
for (const [name, [fields, props]] of Object.entries(CASES)) {
  const { page } = await api('POST', '/pages', { workspaceId: ws, scope: 'private', kind: 'collection', title: `row-page-head: ${name}` })
  await api('PUT', `/pages/${page.id}/collection/fields`, { fields })
  const made = await api('POST', `/pages/${page.id}/collection/rows/batch`, { rows: [{ title: 'Row', props }] })
  rows[name] = made.rows?.[0]?.id ?? (await api('GET', `/pages/${page.id}/collection`)).rows[0].id
}

let failed = 0
for (const [screen, o] of Object.entries({
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 860 } },
})) {
  const ctx = await login(o)
  for (const [name, id] of Object.entries(rows)) {
    const got = []
    for (const open of ['0', '1']) {
      const page = await ctx.newPage()
      await page.addInitScript((v) => {
        localStorage.setItem('inkling:rowProps:expanded', v)
        localStorage.setItem('inkling-locale', 'en')
      }, open)
      await page.goto(`${BASE}/w/${ws}/p/${id}`)
      await page.locator('.ProseMirror').waitFor()
      if (CASES[name][0].length) await page.locator('dl').first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(600)
      got.push(
        await page.evaluate(() => {
          const top = (q) => document.querySelector(q).getBoundingClientRect().top
          return Math.round((top('.ProseMirror') - top('[data-page-title]')) * 10) / 10
        }),
      )
      await page.close()
    }
    const want = EXPECTED[`${screen}, ${name}`]
    const ok = 'print' in args || JSON.stringify(got) === JSON.stringify(want)
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} '${screen}, ${name}': [${got.join(', ')}],${ok ? '' : ` expected ${JSON.stringify(want)}`}`)
  }
  await ctx.close()
}
await browser.close()
process.exit(failed ? 1 : 0)
