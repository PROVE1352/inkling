// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/softRows.test.ts
// Menus and lists share one box (.nd-menu) and one row (.nd-menu-row) in index.css. A row that is filled from edge
// to edge without a corner looks square again, so the class strings are checked here.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const src = new URL('../', import.meta.url)
const css = readFileSync(new URL('index.css', src), 'utf8')
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `${selector} is in index.css`)
  return css.slice(at, css.indexOf('}', at))
}

/** Square on purpose: grid cells and strips, and a card whose own round border cuts the fill. */
const SQUARE = [
  'components/collection/TableView.tsx',
  'components/collection/TimelineView.tsx',
  'components/collection/cells/FieldCell.tsx',
  'components/collection/cells/RelationCell.tsx',
  'components/blocks/PageEmbed.tsx',
]

describe('menu and list rows', () => {
  it('the corner of a row is the corner of its box minus the air between them', () => {
    assert.match(rule('.nd-menu'), /padding: 0\.375rem;/)
    assert.match(rule('.nd-menu'), /border-radius: var\(--radius-lg\);/)
    assert.match(rule('.nd-menu-row'), /border-radius: calc\(var\(--radius-lg\) - 0\.375rem\);/)
  })

  it('a full-width row with a hover fill has a corner', () => {
    const files = readdirSync(src, { recursive: true })
      .map((f) => String(f).replaceAll('\\', '/'))
      .filter((f) => f.endsWith('.tsx') && !SQUARE.includes(f))
    assert.ok(files.length > 100)
    const square = files.flatMap((f) =>
      readFileSync(new URL(f, src), 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${f}:${i + 1}` }))
        .filter(({ line }) => /hover:bg-(hover|active|side)\b/.test(line) && /\bw-full\b/.test(line) && /\btext-left\b/.test(line))
        .filter(({ line }) => !/\brounded|\bnd-menu-row\b/.test(line))
        .map(({ at }) => at),
    )
    assert.deepEqual(square, [])
  })

  it('a line between the groups of a menu keeps air to the box', () => {
    assert.match(rule('.nd-menu-sep'), /margin: 0\.3125rem 0\.5rem;/)
  })

  // docs/adr/2693-*: a bar without a scrolling part named under it would never get its line
  it('the bar of every screen has its line only while the screen is scrolled', () => {
    const pages = readdirSync(new URL('pages/', src)).filter((f) => f.endsWith('.tsx'))
    const bars = pages
      .map((f) => ({ f, text: readFileSync(new URL(`pages/${f}`, src), 'utf8') }))
      .filter(({ text }) => /<header className="[^"]*\bh-12\b/.test(text))
    // the screens built from components/ui share one bar
    const shared = readFileSync(new URL('components/ui/Screen.tsx', src), 'utf8')
    assert.match(shared, /<header className="nd-bar [^"]*\bh-12\b/)
    assert.match(shared, /nd-under-bar/)
    // and the settings of a person, a workspace and the server stand in one frame with that bar
    const frame = readFileSync(new URL('components/SettingsFrame.tsx', src), 'utf8')
    assert.match(frame, /<ScreenHeader\b/)
    assert.match(frame, /nd-under-bar/)
    const onShared = pages.filter((f) => /<(Screen(Header)?|SettingsFrame)\b/.test(readFileSync(new URL(`pages/${f}`, src), 'utf8')))
    assert.ok(bars.length + onShared.length >= 13)
    assert.deepEqual(bars.filter(({ text }) => /<header className="[^"]*\bh-12\b[^"]*border-b/.test(text)).map((b) => b.f), [])
    // the graph does not scroll
    assert.deepEqual(bars.filter(({ f, text }) => f !== 'GraphView.tsx' && !text.includes('nd-under-bar')).map((b) => b.f), [])
  })

  it('a menu opens in 120 ms, closes at once, and does neither under reduced motion', () => {
    assert.match(css, /\n\.nd-pop \{\n {2}animation: nd-menu-in var\(--dur-fast\)/)
    assert.match(rule('.nd-pop.nd-out'), /animation: none;\n {2}opacity: 0;/)
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce) {\n  .nd-enter,'))
    assert.match(reduced.slice(0, reduced.indexOf('animation: none')), /\.nd-pop,/)
  })
})
