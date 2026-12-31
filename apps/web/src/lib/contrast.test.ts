// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The palette in index.css keeps text readable: 4.5:1 on every surface a colour is used on (WCAG AA).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
const theme = css.slice(css.indexOf('@theme {'), css.indexOf('/* Motion durations'))
const darkAt = css.indexOf('.dark {\n  --color-app')
const dark = css.slice(darkAt, css.indexOf('}', darkAt))

// the ground and the surfaces of list and form screens (docs/UI.md) stand with their parts at the end of the file
const parts = css.slice(css.indexOf('/* Screens (components/ui'))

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
    const pop = on(mode, 'pop', WHITE)
    const surfaces: Record<string, Rgb> = {
      page: app,
      sidebar: side,
      'hovered sidebar row': on(mode, 'hover', side),
      'active sidebar row': on(mode, 'active', side),
      menu: pop,
      'hovered menu row': on(mode, 'hover', pop),
      'chosen menu row': on(mode, 'active', pop),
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
      for (const bg of [app, pop, on(mode, 'accent-soft', app)]) {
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

it('"careful" and "done" text on light, also on their own tint', () => {
  const side = on('light', 'side', WHITE)
  for (const [name, tint] of [['amber-600', [254, 154, 0]], ['emerald-600', [0, 188, 125]]] as [string, Rgb][])
    for (const bg of [WHITE, side, tint.map((x) => x * 0.1 + 255 * 0.9) as Rgb]) {
      const r = ratio(on('light', name, bg), bg)
      assert.ok(r >= 4.5, `${name} ${r.toFixed(2)}`)
    }
})

it('white letters on every workspace avatar (oklch 0.54 0.12, any hue)', () => {
  assert.match(readFileSync(new URL('../components/WorkspaceAvatar.tsx', import.meta.url), 'utf8'), /oklch\(0\.54 0\.12 /)
  const toRgb = (L: number, C: number, H: number): Rgb => {
    const [a, b] = [C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)]
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((x) => {
      const v = Math.min(1, Math.max(0, x))
      return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
    }) as Rgb
  }
  for (let h = 0; h < 360; h++) assert.ok(ratio(WHITE, toRgb(0.54, 0.12, h)) >= 4.5, `hue ${h}: ${ratio(WHITE, toRgb(0.54, 0.12, h)).toFixed(2)}`)
})

for (const mode of ['light', 'dark'] as const) {
  describe(`screens built from components/ui, ${mode}`, () => {
    const block = mode === 'dark' ? parts.slice(parts.indexOf('.dark {')) : parts
    const ground = hex(read(block, 'ground'))
    const panel = hex(read(block, 'panel'))
    it('a surface is a step lighter than the ground', () => {
      assert.ok(lum(panel) > lum(ground))
      const r = ratio(panel, ground)
      assert.ok(r >= 1.08, r.toFixed(3))
    })
    it('text on the ground, on a surface, and on what is hovered or filled there', () => {
      for (const bg of [ground, panel, on(mode, 'hover', ground), on(mode, 'hover', panel)])
        for (const name of ['ink', 'sub']) {
          const r = ratio(on(mode, name, bg), bg)
          assert.ok(r >= 4.5, `${name} ${r.toFixed(2)}`)
        }
    })
    it('the danger button and what is late', () => {
      const red: Rgb = mode === 'dark' ? [255, 100, 103] : hex(read(theme, 'red-600'))
      const tint = (bg: Rgb) => bg.map((x, i) => red[i] * 0.09 + x * 0.91) as Rgb
      for (const bg of [ground, panel, on(mode, 'pop', WHITE)]) assert.ok(ratio(red, bg) >= 4.5, ratio(red, bg).toFixed(2))
      const word = mode === 'dark' ? red : (red.map((x) => x * 0.86) as Rgb)
      for (const bg of [tint(ground), tint(panel)]) assert.ok(ratio(word, bg) >= 4.5, ratio(word, bg).toFixed(2))
    })
  })
}
