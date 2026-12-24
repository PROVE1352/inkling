// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The palette in index.css keeps text readable: 4.5:1 on every surface a colour is used on (WCAG AA).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
const theme = css.slice(css.indexOf('@theme {'), css.indexOf('/* Motion durations'))
const darkAt = css.indexOf('.dark {\n  --color-app')
const dark = css.slice(darkAt, css.indexOf('}', darkAt))

type Rgb = [number, number, number]
const read = (block: string, name: string): string | undefined => new RegExp(`--color-${name}: ([^;]+);`).exec(block)?.[1]
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
const colour = (mode: 'light' | 'dark', name: string) => (mode === 'dark' ? read(dark, name) : undefined) ?? read(theme, name)
/** `name` (a solid colour or an rgba() overlay) drawn on `under` */
const on = (mode: 'light' | 'dark', name: string, under: Rgb): Rgb => {
  const value = colour(mode, name)
  assert.ok(value, name)
  if (value.startsWith('#')) return hex(value)
  const [r, g, b, a] = value.match(/[\d.]+/g).map(Number)
  return [r, g, b].map((x, i) => x * a + under[i] * (1 - a)) as Rgb
}
const lum = (c: Rgb) => {
  const [r, g, b] = c.map((x) => (x / 255 <= 0.03928 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const WHITE: Rgb = [255, 255, 255]

for (const mode of ['light', 'dark'] as const) {
  describe(`contrast, ${mode}`, () => {
    const app = on(mode, 'app', WHITE)
    const side = on(mode, 'side', WHITE)
    const surfaces: Record<string, Rgb> = {
      page: app,
      sidebar: side,
      'hovered sidebar row': on(mode, 'hover', side),
      'active sidebar row': on(mode, 'active', side),
    }
    for (const [name, bg] of Object.entries(surfaces))
      it(`secondary text on the ${name}`, () => {
        const r = ratio(on(mode, 'sub', bg), bg)
        assert.ok(r >= 4.5, r.toFixed(2))
      })
    it('white text on an accent button', () => {
      const r = ratio(WHITE, on(mode, 'accent-fill', app))
      assert.ok(r >= 4.5, r.toFixed(2))
    })
    it('accent text on the page and on its soft background', () => {
      for (const bg of [app, on(mode, 'accent-soft', app)]) {
        const r = ratio(on(mode, 'accent', bg), bg)
        assert.ok(r >= 4.5, r.toFixed(2))
      }
    })
  })
}

it('delete and error text on light, hovered rows included', () => {
  const side = on('light', 'side', WHITE)
  for (const bg of [WHITE, side, on('light', 'hover', side)]) {
    const r = ratio(on('light', 'red-600', bg), bg)
    assert.ok(r >= 4.5, r.toFixed(2))
  }
})
