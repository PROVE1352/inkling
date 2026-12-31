// "Cover and recall" (docs/adr/3050-*..3053-*): the bold and highlighted parts of a page as cells that are
// covered until they are pressed. Everything here works on DOM elements and changes only a copy: the live
// editor is read and never written, so the document, its version and its history stay as they are.

/** What is covered: text in these blocks. Headings, code, embeds, charts and views are left as they are. */
const TEXT_BLOCKS = new Set(['paragraph', 'bulletListItem', 'numberedListItem', 'checkListItem', 'toggleListItem', 'quote', 'callout', 'table'])
const MARKED = 'strong, b, [data-style-type="backgroundColor"]'
/** Inline content that is one thing: a formula, a mention. A link is text like any other. */
const ATOM = '[data-inline-content-type]:not([data-inline-content-type="link"])'

/** Lengths are counted in half-width units: Hangul and other wide letters are 2, the rest 1. */
export const LONG = 80 // about two lines on a 390 px phone
export const PHRASE = 40
/** The least that is left of a long one, to say which it is. */
const CUE = 4
/** What a formula counts for: its source says nothing about how wide it is drawn. */
const FORMULA_UNITS = 6

const BOLD = 1
const HIGHLIGHT = 2

type Leaf = {
  /** a text node, or the outermost element of a formula, a mention or a line break */
  node: Text | Element
  kind: 'text' | 'formula' | 'stop'
  text: string
  marks: number
  /** inline code, which cannot be bold in the editor */
  code?: boolean
}
type Point = { leaf: number; offset: number }
type Run = { from: Point; to: Point; marks: number }
export type Answer = { host: Element; leaves: Leaf[]; from: Point; to: Point }

export function units(text: string): number {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    n += (c >= 0x1100 && c < 0x1200) || (c >= 0x2e80 && c < 0xa4d0) || (c >= 0xac00 && c < 0xd7a4) || (c >= 0xf900 && c < 0xfb00) || (c >= 0xff01 && c < 0xff61) ? 2 : 1
  }
  return n
}

function marksOf(node: Node, host: Element): number {
  let marks = 0
  for (let el = node.parentElement; el && el !== host; el = el.parentElement) {
    if (el.tagName === 'STRONG' || el.tagName === 'B') marks |= BOLD
    else if (el.getAttribute('data-style-type') === 'backgroundColor') marks |= HIGHLIGHT
  }
  return marks
}

/** The text of one line of thought (a paragraph, a list item, a table cell) as pieces with their marks. */
function leavesOf(host: Element): Leaf[] {
  const out: Leaf[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? ''
      if (text) out.push({ node: node as Text, kind: 'text', text, marks: marksOf(node, host), code: !!node.parentElement?.closest('code') })
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    const atom = el.matches(ATOM) ? el : el.classList.contains('react-renderer') ? el.querySelector(ATOM) : null
    if (atom) {
      const formula = atom.getAttribute('data-inline-content-type') === 'inlineMath'
      out.push({ node: el, kind: formula ? 'formula' : 'stop', text: '', marks: marksOf(el, host) })
    } else if (el.tagName === 'BR') out.push({ node: el, kind: 'stop', text: '', marks: 0 })
    else el.childNodes.forEach(walk)
  }
  host.childNodes.forEach(walk)
  return out
}

/** The elements that hold the running text of a page: paragraphs, items, body cells of tables. */
const HOST = '.bn-inline-content, td p'

/** Is this text covered at all? Not in headings (a table's header cells too), code, or a page shown inside this one. */
function isOwnText(host: Element, editor: Element): boolean {
  const type = host.closest('.bn-block-content')?.getAttribute('data-content-type') ?? ''
  return TEXT_BLOCKS.has(type) && host.closest('.bn-editor') === editor
}

const slice = (leaves: Leaf[], from: Point, to: Point): string => {
  let s = ''
  for (let i = from.leaf; i <= to.leaf; i++) {
    const { text } = leaves[i]
    s += text.slice(i === from.leaf ? from.offset : 0, i === to.leaf ? to.offset : text.length)
  }
  return s
}
const hasFormula = (leaves: Leaf[], r: { from: Point; to: Point }) => leaves.slice(r.from.leaf, r.to.leaf + 1).some((l) => l.kind === 'formula')
const lengthOf = (leaves: Leaf[], r: { from: Point; to: Point }) =>
  units(slice(leaves, r.from, r.to)) + leaves.slice(r.from.leaf, r.to.leaf + 1).filter((l) => l.kind === 'formula').length * FORMULA_UNITS

const runOf = (leaves: Leaf[], a: number, b: number): Run => ({
  from: { leaf: a, offset: 0 },
  to: { leaf: b, offset: leaves[b].text.length },
  marks: leaves.slice(a, b + 1).reduce((m, l) => m | l.marks, 0),
})

/** Neighbouring marked pieces, joined over what lies between two halves of one word or of one phrase. */
function runsOf(leaves: Leaf[], marked: (l: Leaf) => boolean): Run[] {
  const out: [number, number][] = []
  leaves.forEach((l, i) => {
    if (l.kind === 'stop' || !marked(l)) return
    const last = out[out.length - 1]
    if (last && joins(leaves, last[1], i)) last[1] = i
    else out.push([i, i])
  })
  return out.map(([a, b]) => runOf(leaves, a, b))
}

function joins(leaves: Leaf[], a: number, b: number): boolean {
  const between = leaves.slice(a + 1, b)
  if (between.length === 0) return true
  if (between.some((l) => l.kind === 'stop')) return false
  const text = between.map((l) => l.text).join('')
  // "기울기 $∇L$의 크기": a formula and inline code cannot be bold themselves, the words on both sides are
  if (between.some((l) => l.kind === 'formula' || l.code)) return between.every((l) => l.kind === 'formula' || l.code || !l.text.trim())
  // **이**분**탐색**: letters between two pieces of the same word
  return /^[\p{L}\p{N}\p{M}]+$/u.test(text) && /[\p{L}\p{N}\p{M}]$/u.test(leaves[a].text) && /^[\p{L}\p{N}]/u.test(leaves[b].text)
}

/** With the formulas and inline code that touch it: "**`malloc` 함수**" is bold on the second word only. */
function widened(leaves: Leaf[], run: Run): Run {
  const loose = (l: Leaf | undefined) => !!l && l.marks === 0 && (l.kind === 'formula' || !!l.code)
  let a = run.from.leaf
  let b = run.to.leaf
  while (loose(leaves[a - 1])) a--
  while (loose(leaves[b + 1])) b++
  return a === run.from.leaf && b === run.to.leaf ? run : { ...runOf(leaves, a, b), marks: run.marks }
}

/** Without the spaces and the closing punctuation at its ends; null when nothing worth covering is left. */
function trimmed(leaves: Leaf[], run: Run): Run | null {
  const from = { ...run.from }
  const to = { ...run.to }
  while (from.leaf <= to.leaf) {
    const l = leaves[from.leaf]
    if (l.kind === 'formula') break
    const end = from.leaf === to.leaf ? to.offset : l.text.length
    const m = /^[\s,.:;·]*/.exec(l.text.slice(from.offset, end))![0].length
    from.offset += m
    if (from.offset < end) break
    from.leaf++
    from.offset = 0
  }
  if (from.leaf > to.leaf) return null
  while (to.leaf >= from.leaf) {
    const l = leaves[to.leaf]
    if (l.kind === 'formula') break
    const start = to.leaf === from.leaf ? from.offset : 0
    const m = /[\s,.:;·]*$/.exec(l.text.slice(start, to.offset))![0].length
    to.offset -= m
    if (to.offset > start) break
    to.leaf--
    if (to.leaf >= 0) to.offset = leaves[to.leaf].text.length
  }
  const text = slice(leaves, from, to)
  // "1." or "①" at the start of a line numbers it
  if (run.from.leaf === 0 && /^\s*([([]?\d{1,2}[.)\]]|[①-⑳])\s*$/.test(slice(leaves, run.from, run.to))) return null
  if (!/[\p{L}\p{N}\p{S}]/u.test(text) && !hasFormula(leaves, { from, to })) return null
  return { from, to, marks: run.marks }
}

/** The run without its first word, which stays readable as the cue (two words where the first is a single letter). */
function afterFirstWord(leaves: Leaf[], run: Run): Run | null {
  let read = 0
  for (let i = run.from.leaf; i <= run.to.leaf; i++) {
    const start = i === run.from.leaf ? run.from.offset : 0
    const end = i === run.to.leaf ? run.to.offset : leaves[i].text.length
    const text = leaves[i].text.slice(start, end)
    for (const m of text.matchAll(/\s+/g)) {
      if (read + units(text.slice(0, m.index)) >= CUE) return trimmed(leaves, { ...run, from: { leaf: i, offset: start + m.index } })
    }
    read += units(text)
  }
  return run
}

/**
 * A bold line of its own above the text it names ("**정규형 정리**" and then a list) is a heading somebody did
 * not make one: a short paragraph, all bold, no sentence end, with something other than such a line under it.
 */
function isTitleLine(host: Element, leaves: Leaf[]): boolean {
  if (host.closest('.bn-block-content')?.getAttribute('data-content-type') !== 'paragraph') return false
  const text = leaves.map((l) => l.text).join('').trim()
  if (!text || units(text) > PHRASE || /[.!?。]$/.test(text)) return false
  if (!leaves.every((l) => l.marks === BOLD || (l.kind === 'text' && !l.text.trim()) || (l.kind === 'stop' && l.marks === 0 && l.node.nodeName === 'BR'))) return false
  const outer = host.closest('.bn-block-outer')
  const under = outer?.querySelector(':scope > .bn-block > .bn-block-group > .bn-block-outer') ?? outer?.nextElementSibling
  const content = under?.querySelector('.bn-block-content')
  if (!content || content.getAttribute('data-content-type') === 'heading') return false
  const plain = (content.textContent ?? '').trim()
  const strong = content.querySelector('strong')
  return plain !== '' && !(content.getAttribute('data-content-type') === 'paragraph' && strong?.textContent?.trim() === plain)
}

/** The parts of a page that would be covered, in the order they are read. `editor`: its `.bn-editor`, live or copied. */
export function findAnswers(editor: Element): Answer[] {
  const found: { host: Element; leaves: Leaf[]; runs: Run[] }[] = []
  let all = 0
  let bold = 0
  for (const host of editor.querySelectorAll(HOST)) {
    if (!isOwnText(host, editor)) continue
    const leaves = leavesOf(host)
    for (const l of leaves) all += l.kind === 'formula' ? FORMULA_UNITS : units(l.text)
    if (!host.querySelector(MARKED) || isTitleLine(host, leaves)) continue
    const runs = runsOf(leaves, (l) => l.marks !== 0).map((r) => widened(leaves, r))
    for (const r of runs) bold += lengthOf(leaves, r)
    found.push({ host, leaves, runs })
  }
  // Where most of the text is bold, bold no longer says what matters: whole sentences stay as they are.
  const mostlyBold = bold * 2 > all

  const out: Answer[] = []
  for (const { host, leaves, runs } of found) {
    for (const raw of runs) {
      const run = trimmed(leaves, raw)
      if (!run) continue
      let cells: (Run | null)[] = [run]
      const length = lengthOf(leaves, run)
      if (length > PHRASE) {
        // a highlighted word in a bold sentence (or the other way round): marked twice, that is the answer
        const both = runsOf(leaves, (l) => l.marks === (BOLD | HIGHLIGHT)).filter((r) => r.from.leaf >= run.from.leaf && r.to.leaf <= run.to.leaf)
        const twice = both.reduce((n, r) => n + lengthOf(leaves, r), 0)
        if (both.length && twice * 2 <= length) cells = both.map((r) => trimmed(leaves, r))
        else if (mostlyBold && !(run.marks & HIGHLIGHT)) cells = []
        else if (length > LONG) cells = [afterFirstWord(leaves, run)]
      }
      for (const c of cells) if (c) out.push({ host, leaves, from: c.from, to: c.to })
    }
  }
  return out
}

/** Is there anything to cover on this page? Read when the page's menu opens. */
export function hasAnswers(editor: Element): boolean {
  return !!editor.querySelector(MARKED) && findAnswers(editor).length > 0
}

export const answerText = (a: Answer): string => slice(a.leaves, a.from, a.to)

/**
 * Wraps every answer of a copied editor (never the live one) into a cell: `.nd-recall-cell` holding
 * `.nd-recall-answer`. The answer stays in place, made invisible by CSS, so the lines break where they do
 * when it is shown.
 */
export function coverAnswers(copy: Element): HTMLElement[] {
  const answers = findAnswers(copy)
  const doc = copy.ownerDocument
  const cells: HTMLElement[] = []
  // from the last one back: taking a piece out leaves the points before it as they are
  for (let i = answers.length - 1; i >= 0; i--) {
    const { leaves, from, to } = answers[i]
    const range = doc.createRange()
    const a = leaves[from.leaf]
    const b = leaves[to.leaf]
    if (a.kind === 'text') range.setStart(a.node, from.offset)
    else range.setStartBefore(a.node)
    if (b.kind === 'text') range.setEnd(b.node, to.offset)
    else range.setEndAfter(b.node)
    const answer = doc.createElement('span')
    answer.className = 'nd-recall-answer'
    answer.append(range.extractContents())
    const cell = doc.createElement('span')
    cell.className = 'nd-recall-cell'
    cell.append(answer)
    range.insertNode(cell)
    cells.unshift(cell)
  }
  return cells
}

/**
 * Room added at the end of a short answer, in em, so that its cell says "short" and not "three letters": the
 * width goes up to the next multiple of 3 em. Long answers get none; their length says little by itself. The
 * room stays when the answer is shown, or the text would move (docs/adr/3051-*).
 */
export function padFor(em: number): number {
  if (em >= 9) return 0
  // a hair over a step (3.1) is that step
  const step = Math.max(1, Math.ceil(em / 3 - 0.05)) * 3
  return Math.max(0, Math.round((step - em) * 100) / 100)
}

/**
 * Pads the cells: all are measured first, then all are written. A padded cell stays on one line (a second line
 * would say "two words"), unless its line has no room for it, as in a narrow table column.
 */
export function padCells(cells: HTMLElement[]): void {
  const pads = cells.map((cell) => {
    let px = 0
    for (const r of cell.firstElementChild!.getClientRects()) px += r.width
    const size = parseFloat(getComputedStyle(cell).fontSize) || 16
    // not drawn yet (inside a closed toggle): from the letters
    const em = px > 0 ? px / size : units(cell.textContent ?? '') / 2
    const pad = padFor(em)
    const room = (cell.closest(HOST)?.clientWidth ?? 0) / size
    return em < 9 && (room === 0 || em + pad + 0.5 <= room) ? pad : null
  })
  cells.forEach((cell, i) => {
    const pad = pads[i]
    if (pad === null) return
    cell.classList.add('nd-recall-short')
    cell.style.setProperty('--nd-recall-pad', `${pad}em`)
  })
}

/**
 * A still copy of the page's column (title, properties, text) to cover: no ids or handlers, nothing that can
 * be edited, followed or typed into, and no tooltips. Block ids are kept as `data-recall-block`.
 */
export function copyColumn(column: HTMLElement): HTMLElement {
  const copy = stillCopy(column)
  // the entrance animation, and the buttons that appear when the pointer is over the page
  copy.classList.remove('nd-fade', 'nd-enter', 'group/page')
  return copy
}

/** The ids inside a copied drawing and what refers to them, renamed: the drawing under it is hidden, and so is a
    clip or a gradient taken from there. */
function ownIds(svg: Element): void {
  const ids = new Map([...svg.querySelectorAll('[id]')].map((el) => [el.id, `rc-${el.id}`]))
  if (ids.size === 0) return
  const renamed = (v: string) =>
    v.replace(/#([^\s)"',{>]+)/g, (all, id: string) => {
      // in a style, "#a:hover" and "#a.b" name a; elsewhere an id may hold a colon or a dot
      const known = ids.has(id) ? id : id.split(/[:.]/)[0]
      return ids.has(known) ? `#${ids.get(known)}${id.slice(known.length)}` : all
    })
  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    if (ids.has(el.id)) el.id = ids.get(el.id)!
    for (const a of [...el.attributes]) if (a.value.includes('#')) el.setAttribute(a.name, renamed(a.value))
    if (el.tagName.toLowerCase() === 'style') el.textContent = renamed(el.textContent ?? '')
  }
}

function stillCopy(column: HTMLElement): HTMLElement {
  const copy = column.cloneNode(true) as HTMLElement
  const from = column.querySelectorAll<HTMLElement>('img, canvas')
  copy.querySelectorAll<HTMLElement>('img, canvas').forEach((el, i) => {
    const src = from[i]
    if (el.tagName === 'IMG') {
      // the picture's room before the copy has it
      const { naturalWidth: w, naturalHeight: h } = src as HTMLImageElement
      if (w && h && !el.hasAttribute('width')) {
        el.setAttribute('width', String(w))
        el.setAttribute('height', String(h))
      }
      return
    }
    try {
      ;(el as HTMLCanvasElement).getContext('2d')?.drawImage(src as HTMLCanvasElement, 0, 0)
    } catch {
      // an empty canvas has nothing to copy
    }
  })
  for (const el of copy.querySelectorAll('[data-button-settings], [data-pdf-host], .bn-toggle-add-block-button, [class*="collaboration-cursor"], .table-widgets-container, style, script')) if (!el.closest('svg')) el.remove()
  for (const svg of copy.querySelectorAll('svg')) if (!svg.parentElement?.closest('svg')) ownIds(svg)
  for (const el of [copy, ...copy.querySelectorAll('*')]) {
    const id = el.getAttribute('data-id')
    if (id && el.classList.contains('bn-block-outer')) el.setAttribute('data-recall-block', id)
    for (const name of ['data-id', 'contenteditable', 'draggable', 'title', 'href', 'data-testid', 'autofocus', 'data-is-empty-and-focused']) if (name !== 'href' || !el.closest('svg')) el.removeAttribute(name)
    if (el.id && !el.closest('svg')) el.removeAttribute('id')
    if (el.hasAttribute('tabindex') || /^(BUTTON|INPUT|SELECT|TEXTAREA|IFRAME|VIDEO|AUDIO)$/.test(el.tagName)) el.setAttribute('tabindex', '-1')
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') el.setAttribute('readonly', '')
    if (el.tagName === 'IFRAME') el.setAttribute('loading', 'lazy')
  }
  return copy
}

/** Blocks that are drawn as they were written. The others (a chart, a database view, another page, a query, a link's
    card, a button) are drawn by something that loads, and change without an edit of this page. */
const STILL = new Set([...TEXT_BLOCKS, 'heading', 'divider', 'image', 'video', 'audio', 'file', 'math'])

/** The page's own live blocks: their content elements by block id. `attr`: where the id is (live or copied). */
export function liveBlocks(editor: Element, attr: string): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>()
  for (const content of editor.querySelectorAll<HTMLElement>('.bn-block-content')) {
    if (STILL.has(content.getAttribute('data-content-type') ?? '') || content.closest('.bn-editor') !== editor) continue
    const id = content.closest('.bn-block-outer')?.getAttribute(attr)
    if (id) out.set(id, content)
  }
  return out
}

const WAITING = '[data-print-pending], [aria-busy="true"], .animate-spin'
/** The boxes of a database view and of another page that scroll by themselves. */
export const LIVE_BOX = '.nd-dbview-body, .nd-embed-body'

/** Is something in this block still being fetched or drawn? */
export const isWaiting = (content: Element): boolean => !!content.querySelector(WAITING)

/**
 * A live block as it is now. What has not arrived is left out rather than shown as an empty place: the block then says
 * what it is by its title, or by `name` where it has none.
 */
export function copyLive(content: HTMLElement, name: string): HTMLElement {
  const copy = stillCopy(content)
  // "Edit chart", "Open database": they would do nothing here. A button block stays, it is what the block is.
  for (const el of copy.querySelectorAll('[data-chart-block] button, [data-print-hide]:not([data-inkling-button])')) el.remove()
  for (const el of copy.querySelectorAll(WAITING)) (el.closest(LIVE_BOX) ?? el).remove()
  for (const box of copy.querySelectorAll(LIVE_BOX)) if (!box.textContent?.trim() && !box.querySelector('img, svg, canvas, iframe, video')) box.remove()
  if (!copy.textContent?.trim() && !copy.querySelector('img, canvas, iframe, video, svg[role]')) {
    const line = copy.ownerDocument.createElement('p')
    line.className = 'nd-recall-name'
    line.textContent = name
    copy.append(line)
  }
  return copy
}

/** Puts a newer copy in the place of an old one. The box that scrolls stays, so a finger moving it keeps it. */
export function replaceLive(old: HTMLElement, now: HTMLElement): void {
  if (old.innerHTML === now.innerHTML) return
  const [a, b] = [old.querySelector(LIVE_BOX), now.querySelector(LIVE_BOX)]
  if (a && b) {
    const at = [a.scrollTop, a.scrollLeft]
    a.replaceChildren(...b.childNodes)
    b.replaceWith(a)
    old.replaceChildren(...now.childNodes)
    ;[a.scrollTop, a.scrollLeft] = at
  } else old.replaceChildren(...now.childNodes)
}

/**
 * Keys that would reach the page under this one although nothing there has the focus: a browser undoes the last typing
 * of the frame whatever is focused, and the pen's undo and a table's paste listen on the window.
 */
function isEditingKey(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey'>): boolean {
  if (e.key === 'Backspace' || e.key === 'Delete') return true
  return (e.metaKey || e.ctrlKey) && ['z', 'y', 'x', 'v'].includes(e.key.toLowerCase())
}

/**
 * Keeps the page in `pane` from being edited while `over()` stands on it: keys, pastes and input meant for it stop at the
 * window, before the editor, the pen or a table sees them, and so do editing keys that are meant for nobody. The app
 * around the pane (the sidebar, a dialog) keeps its keys. Returns the release.
 */
export function guardUnder(pane: Element, over: () => Element | null): () => void {
  const doc = pane.ownerDocument
  const win = doc.defaultView!
  const inOver = (n: Node) => !!over()?.contains(n)
  const under = (n: Node) => pane.contains(n) && !inOver(n)
  const at = doc.activeElement
  if (at && under(at)) (at as HTMLElement).blur()
  const guard = (e: Event) => {
    const n = e.target as Node
    if (!n.nodeType) return
    const edits = e.type === 'keydown' ? isEditingKey(e as KeyboardEvent) : e.type !== 'beforeinput'
    if (!under(n) && !(edits && (n === doc.body || inOver(n)))) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const types = ['keydown', 'beforeinput', 'paste', 'cut', 'drop']
  for (const t of types) win.addEventListener(t, guard, true)
  return () => types.forEach((t) => win.removeEventListener(t, guard, true))
}

/** Where a cell is in the page, to find it again in a newer copy. */
export function cellKeys(cells: HTMLElement[]): string[] {
  const seen = new Map<string, number>()
  return cells.map((c) => {
    const key = `${c.closest('[data-recall-block]')?.getAttribute('data-recall-block') ?? ''}\n${c.textContent ?? ''}`
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    return `${key}\n${n}`
  })
}

/** The closed toggles around `el` in the copy, outermost first. */
export function closedToggles(el: Element): HTMLElement[] {
  const out: HTMLElement[] = []
  for (let group = el.closest('.bn-block-group'); group; group = group.parentElement?.closest('.bn-block-group') ?? null) {
    const wrapper = group.parentElement?.querySelector<HTMLElement>(':scope > .bn-block-content .bn-toggle-wrapper[data-show-children="false"]')
    if (wrapper) out.unshift(wrapper)
  }
  return out
}

/** What a selection copies: a covered cell is a blank there too. */
export function copiedText(part: DocumentFragment | Element): string {
  const box = part.ownerDocument.createElement('div')
  box.append(part.cloneNode(true))
  for (const c of box.querySelectorAll('.nd-recall-cell[data-covered]')) c.replaceWith('____')
  for (const m of box.querySelectorAll('.katex-html')) m.remove() // KaTeX writes a formula twice
  const lines = [...box.querySelectorAll('.bn-block-content')].flatMap((c) => {
    const rows = [...c.querySelectorAll('tr')]
    return rows.length ? rows.map((r) => [...r.children].map((d) => d.textContent ?? '').join('\t')) : [c.textContent ?? '']
  })
  return lines.length ? lines.join('\n') : (box.textContent ?? '')
}

export type RecallKey = 'next' | 'previous' | 'toggle' | 'end'
export function recallKey(key: string): RecallKey | null {
  if (key === 'ArrowRight') return 'next'
  if (key === 'ArrowLeft') return 'previous'
  if (key === ' ' || key === 'Enter') return 'toggle'
  return key === 'Escape' ? 'end' : null
}

/** The distance from a point to the nearest of `rects`; a finger that lands just beside a cell means the cell. */
export function distanceTo(rects: Iterable<{ left: number; right: number; top: number; bottom: number }>, x: number, y: number): number {
  let best = Infinity
  for (const r of rects) best = Math.min(best, Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom)))
  return best
}
