// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Every nd-* class belongs to one stylesheet. Screens are loaded one by one and their CSS stays, so a name that two files
// use for two things looks right until the other screen has been open (the sidebar's rows took the right panel's size).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Restates for paper what the others draw on the screen. */
const PAPER = 'print.css'
/** Meant: the second file adds to the class of the first. */
const SHARED: Record<string, string[]> = {
  // a surface in the right panel's column does not shrink; in the settings window it is no box (`.nd-set-body .nd-panel`)
  'nd-panel': ['components/settings.css', 'index.css', 'pages/pageView.css'],
  // parts inside the settings window only (`.nd-set-body …`)
  'nd-label': ['components/settings.css', 'index.css'],
  'nd-notice': ['components/settings.css', 'index.css'],
  // room under a list while the quick note button stands over it (`main:has(~ .qn-fab)`)
  'nd-under-bar': ['components/quickNote/quickNote.css', 'index.css'],
  // shared parts inside a database's own boxes (`.nd-db-section > .nd-btn`): nothing outside them changes
  'nd-btn': ['components/collection/collection.css', 'index.css'],
  'nd-field': ['components/collection/collection.css', 'index.css'],
  'nd-seg': ['components/collection/collection.css', 'index.css'],
}

/** The classes a stylesheet styles: those in the last part of a selector. What stands before it (`.nd-row:hover > .x`) is only where. */
export function styled(css: string): Set<string> {
  const names = new Set<string>()
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const [, head] of plain.matchAll(/([^{};]+)\{/g)) {
    if (head.trim().startsWith('@')) continue
    // commas inside :is(...) are no new selector
    let depth = 0
    let one = ''
    const selectors: string[] = []
    for (const c of head) {
      if (c === '(') depth++
      if (c === ')') depth--
      if (c === ',' && depth === 0) {
        selectors.push(one)
        one = ''
      } else one += c
    }
    selectors.push(one)
    for (const s of selectors) {
      depth = 0
      let from = 0
      const t = s.trim()
      for (let i = 0; i < t.length; i++) {
        if (t[i] === '(' || t[i] === '[') depth++
        else if (t[i] === ')' || t[i] === ']') depth--
        else if (depth === 0 && /[\s>+~]/.test(t[i])) from = i + 1
      }
      const last = t.slice(from).replace(/:(?:has|not)\((?:[^()]|\([^()]*\))*\)/g, '')
      for (const [, name] of last.matchAll(/\.(nd-[\w-]+)/g)) names.add(name)
    }
  }
  return names
}

const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).map((f) => f.split(path.sep).join('/'))

describe('nd-* class names', () => {
  it('finds what a selector styles, not where', () => {
    const css = '/* .nd-no { } */ @media (hover: hover) { .nd-a > .nd-b:hover, :is(a, button).nd-c:not(.nd-no) { color: red } } body:has(.nd-no) .nd-d { x: y } .nd-e, .nd-f[data-x] { }'
    assert.deepEqual([...styled(css)].sort(), ['nd-b', 'nd-c', 'nd-d', 'nd-e', 'nd-f'])
  })

  it('each is styled by one stylesheet', () => {
    const by = new Map<string, string[]>()
    for (const f of files.filter((f) => f !== PAPER)) for (const n of styled(readFileSync(path.join(SRC, f), 'utf8'))) by.set(n, [...(by.get(n) ?? []), f])
    assert.ok(by.size > 50, 'the stylesheets were found')
    const twice = Object.fromEntries([...by].filter(([, f]) => f.length > 1).map(([n, f]) => [n, f.sort()]))
    // a new one: give it another name, or say here why both files style it
    assert.deepEqual(twice, SHARED)
  })
})
