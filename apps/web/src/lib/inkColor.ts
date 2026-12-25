// How a stored ink colour looks on the page (docs/adr/2922-*). Strokes keep the colour they were written in;
// only the drawing on a dark page differs, and only for colours nobody could see there.
import type { InkStroke } from '@inkling/shared'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** WCAG relative luminance of `#rgb` / `#rrggbb`; null for anything else. */
function luminance(color: string): number | null {
  const m = /^#(?:([0-9a-f]{3})|([0-9a-f]{6}))$/i.exec(color.trim())
  if (!m) return null
  const hex = m[2] ?? [...m[1]].map((c) => c + c).join('')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Black and nearly black ink: under 1.6:1 on the dark page (#191919). The blue and red of the pen are not. */
export function isDarkInk(color: string): boolean {
  const l = luminance(color)
  return l !== null && l < 0.045
}

const boxes = new WeakMap<number[], Rect>()

/** The box of a stored stroke, its width included; kept per stroke (drawing renders on every frame). */
export function strokeBox(s: Pick<InkStroke, 'points' | 'size'>): Rect {
  const known = boxes.get(s.points)
  if (known) return known
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 2 < s.points.length; i += 3) {
    x0 = Math.min(x0, s.points[i])
    x1 = Math.max(x1, s.points[i])
    y0 = Math.min(y0, s.points[i + 1])
    y1 = Math.max(y1, s.points[i + 1])
  }
  const box = { x: x0 - s.size, y: y0 - s.size, w: x1 - x0 + 2 * s.size, h: y1 - y0 + 2 * s.size }
  boxes.set(s.points, box)
  return box
}

export function touches(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** What has its own ground in both themes: pictures, videos, embeds and the pages of a PDF. Diagrams follow the theme. */
const PICTURES = 'img:not(.nd-mermaid-img), video, iframe, canvas.nd-pdf-canvas'
/** Smaller ones are icons in a line of text. */
const PICTURE_MIN = 32

/** The pictures inside `column`, in the coordinates of the ink layer (`scale` = screen px per ink px). */
export function pictureRects(column: HTMLElement, scale: number): Rect[] {
  const c = column.getBoundingClientRect()
  const out: Rect[] = []
  for (const el of column.querySelectorAll(PICTURES)) {
    const r = el.getBoundingClientRect()
    if (r.width < PICTURE_MIN || r.height < PICTURE_MIN) continue
    out.push({ x: (r.left - c.left) / scale, y: (r.top - c.top) / scale, w: r.width / scale, h: r.height / scale })
  }
  return out
}
