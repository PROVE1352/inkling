// Where the person is working: in the page's text, or in a database shown in it (its block, a list that block
// opened, the row beside the page). The text changes only while it has the focus itself (docs/adr/2833-*). One set of
// listeners on the window decides for every way in:
//
// - A browser keeps the focus and the selection in the text when the press is inside selected text, or on something
//   that cannot be focused. So a press in a database drops a selection of text outside it, and the focus is put
//   where the press was.
// - ⌘Z with the focus on nothing (a row deleted, a view switched by someone else) takes back the last thing typed
//   anywhere in the document. It is the table's, once everyone else (a canvas, a dialog, the pen) had their turn.
// - ⌘Z in a field with nothing of its own to undo does the same. Fields here have an undo of their own.
//
// The place is moved by what the person does, a press or a key, and by nothing else: a cell that saves, rows that are
// drawn again and a list that gives the focus back do not move it. It lasts as long as the table is on the page. In
// doubt nothing is held back: being kept from writing is worse than a key too many.
import { popoverAnchor } from '../components/Popover'

type Field = HTMLInputElement | HTMLTextAreaElement

/** Marks the parts of a database view block that are the database's; its title line is the page's. */
const BLOCK = '[data-dbview-block]'
const OWN_PARTS = '[data-own-keys], button, select, a[href]'
const PEEK = '[data-testid="row-peek"]'
/** What stands over the page: it has its own keys, and closing it leaves the person where they were. */
const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"], .nd-pop, .nd-backdrop, [data-testid="recall"]'
/** Fields with their own undo wherever the person is: the page's title and a row's properties stand over its text. */
const HEAD_FIELDS = '.nd-doc-head'

const elementOf = (n: EventTarget | Node | null): Element | null => {
  const node = n as Node | null
  return node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null)
}

/** The database (block or row panel) that `n` belongs to, through the lists and questions opened from it. */
export function databaseOf(n: EventTarget | Node | null): Element | null {
  for (let el = elementOf(n); el; ) {
    const own = el.closest(OWN_PARTS)?.closest(BLOCK)
    const near = el.closest(`${BLOCK}, ${PEEK}`)
    if (near?.matches(PEEK)) return near
    // a copy of the page (cover and recall, slides) is not the page
    if (near && !near.closest(OVER)) return own ?? databaseOf(near.parentElement)
    if (near) return near.closest(PEEK) ? (own ?? near.closest(PEEK)) : null
    let from: HTMLElement | null = null
    for (let up: Element | null = el; up && !from; up = up.parentElement) from = popoverAnchor(up)
    el = from
  }
  return null
}

/** Text of an editor: not a button, a table or a field that stands in it. */
const isText = (n: EventTarget | Node | null) => elementOf(n)?.closest('[contenteditable]')?.getAttribute('contenteditable') === 'true' && !isField(n)

const TYPED = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', 'date'])
function isField(n: EventTarget | Node | null): n is Field {
  const el = n as Element | null
  return el?.tagName === 'TEXTAREA' || (el?.tagName === 'INPUT' && TYPED.has((el as HTMLInputElement).type))
}

/** The letter of a key, also while a Korean or Cyrillic keyboard is on: some systems then report "ㅋ" for ⌘Z. */
export const keyLetter = (e: KeyboardEvent) => (e.key.length === 1 && e.key > '\x7f' && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key).toLowerCase()
const isUndo = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && ['z', 'y'].includes(keyLetter(e))
const isRedo = (e: KeyboardEvent) => e.shiftKey || keyLetter(e) === 'y'

// ---------------------------------------------------------------------------
// where the person is
// ---------------------------------------------------------------------------

let place: Element | null = null
/** the place a row panel was opened from */
let behind: Element | null = null
let lastSpot: Element | null = null
/** a database touched with a finger: a drag there ends without a press */
let touched: Element | null = null
/** the database the person has just left by a press; its lists and fields may still give the focus back to it */
let left: { from: Element; at: number } | null = null
/** the table went away and the person has done nothing since */
let gone = false
const undoOf = new WeakMap<Element, (dir: 'undo' | 'redo') => void>()

function enter(at: Element, spot: Element | null) {
  if (place !== at) {
    if (at.matches(PEEK) && place && !place.matches(PEEK)) behind = place
    place = at
  }
  gone = false
  if (spot) lastSpot = spot
  dropTextSelection(at)
}

/** Esc, or a move that means something else than the table. */
export function leaveDatabase(): void {
  place = null
  behind = null
  touched = null
  gone = false
}

/** A write from a database. It does not move anyone there; only a card dropped with a finger was no press until now. */
export function workedIn(el: Element | null): void {
  const at = databaseOf(el)
  if (!at) return
  if (touched === at && currentPlace() !== at) enter(at, null)
  // the cell or card is often drawn anew by the write, and its question closes with a short fade: the keyboard goes on there
  for (const ms of [0, 250]) setTimeout(() => currentPlace() === at && focusOnNothing(at.ownerDocument) && settle(), ms)
}

/** What ⌘Z does while the focus is on nothing in particular. */
export function bindDatabaseUndo(el: Element | null, undo: (dir: 'undo' | 'redo') => void): void {
  const at = el?.closest(BLOCK)
  if (at) undoOf.set(at, undo)
}

/**
 * What ⌘Z does in an editor that does not have the focus (docs/adr/2957-*). A block deleted from its menu, a button of the
 * toolbar, a checkbox: they leave the focus on nothing or on themselves. The key then reached nobody, or the browser's
 * own undo, which knows only what it typed itself and puts back text that the editor has changed since.
 */
export function bindTextUndo(text: HTMLElement, undo: (dir: 'undo' | 'redo') => void): void {
  textUndo.set(text, undo)
}
const textUndo = new WeakMap<Element, (dir: 'undo' | 'redo') => void>()
let lastText: Element | null = null

/** The text around `n`, or without it the one the person was in last, else the page's. */
const textOf = (doc: Document, n?: EventTarget | null): Element | null => {
  if (n) {
    for (let el = elementOf(n); el; el = el.parentElement) if (textUndo.has(el)) return el
    return null
  }
  const open = (el: Element | null | undefined) => !!el?.isConnected && el.getAttribute('contenteditable') === 'true' && textUndo.has(el)
  return open(lastText) ? lastText : ([...doc.querySelectorAll('.bn-editor')].find(open) ?? null)
}

/** A page editor starts: what someone did on the page before it is over. */
export function forgetClosedDatabase(): void {
  if (!currentPlace()) leaveDatabase()
}

/** The database the person works in, while it is on the page. */
const currentPlace = (): Element | null => {
  if (place && !place.isConnected) {
    place = behind?.isConnected ? behind : null
    behind = null
    gone = !place
  }
  return place
}

/** The person works in the database `n` is part of. */
export const worksInDatabaseOf = (n: EventTarget | null): boolean => {
  const at = databaseOf(n)
  return !!at && at === currentPlace()
}

/** Something that opens by itself in the table (a row that has just arrived) may take the keyboard: nobody types elsewhere. */
export function mayTakeFocus(el: Element | null): boolean {
  const now = el?.ownerDocument.activeElement
  if (!el || !now || now === el.ownerDocument.body || el.contains(now)) return true
  return !(isText(now) || isField(now)) || worksInDatabaseOf(el)
}

type Selection = { empty: boolean; $head: unknown; constructor: { near?: (at: unknown) => unknown } }
type View = { state: { selection: Selection; tr: { setSelection(s: unknown): unknown } }; dispatch(tr: unknown): void }

function dropTextSelection(at: Element) {
  const doc = at.ownerDocument
  const sel = doc.getSelection()
  const outside = (n: Node | null) => !!n && databaseOf(n) !== at
  // the editor remembers its own: given the focus back by a dialog or a list, it would select the text again
  const texts = new Set([at.closest('.ProseMirror'), behind?.closest('.ProseMirror')])
  for (const text of texts) {
    const view = (text as { editor?: { view?: View } } | null | undefined)?.editor?.view
    const now = view?.state.selection
    if (view && now && !now.empty && now.constructor.near) view.dispatch(view.state.tr.setSelection(now.constructor.near(now.$head)))
  }
  if (sel?.rangeCount && (outside(sel.anchorNode) || outside(sel.focusNode))) sel.removeAllRanges()
}

const focusOnNothing = (doc: Document) => !doc.activeElement || doc.activeElement === doc.body || doc.activeElement === doc.documentElement
/** A window, a question or a copy of the page stands over the table. */
const covered = (at: Element) => [...at.ownerDocument.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-testid="recall"]')].some((d) => d !== at && !d.contains(at) && !d.closest('[aria-hidden="true"]'))

/** The focus is not where the person has just `pressed`, or nowhere although they work in a database: to it. */
function settle(pressed = false) {
  const at = currentPlace()
  if (!at) return
  const doc = at.ownerDocument
  const now = doc.activeElement
  const nowhere = focusOnNothing(doc)
  if (!nowhere && !(pressed && databaseOf(now) !== at)) return
  // a list or a question opened from it is about to take the focus itself
  if (nowhere && (covered(at) || doc.querySelector('[data-cell-popup]'))) return
  const spot = lastSpot?.isConnected && databaseOf(lastSpot) === at ? lastSpot.closest<HTMLElement>('[data-cell], button:not(:disabled), a[href], input, textarea, select, [tabindex]') : null
  const to = (spot && databaseOf(spot) === at ? spot : null) ?? entryOf(at.matches(PEEK) ? at : at.querySelector('[data-own-keys]'))
  if (to) to.focus({ preventScroll: true })
  if (doc.activeElement !== to && !nowhere) (now as HTMLElement).blur()
  dropTextSelection(at)
}

/** Where the keyboard enters a view: the grid's Tab stop, else the first thing to press. */
export function entryOf(box: Element | null): HTMLElement | null {
  return box?.querySelector<HTMLElement>('[data-cell][tabindex="0"]') ?? box?.querySelector<HTMLElement>('button:not(:disabled), [tabindex="0"]') ?? null
}

// ---------------------------------------------------------------------------
// undo of a field
// ---------------------------------------------------------------------------

type History = { values: string[]; at: number; kind: string; time: number }
const histories = new WeakMap<Field, History>()
/** Typing within this time is one step. */
const RUN_MS = 1000

const historyOf = (f: Field): History => {
  let h = histories.get(f)
  // a value set by the screen (another row, a cleared field) starts over
  if (!h || h.values[h.at] !== f.value) histories.set(f, (h = { values: [f.value], at: 0, kind: '', time: 0 }))
  return h
}

function recordInput(f: Field, inputType: string, now = Date.now()) {
  const h = histories.get(f)
  if (!h || h.values[h.at] === f.value) return
  const kind = /^insert(Text|CompositionText)/.test(inputType) ? 'type' : /^delete/.test(inputType) ? 'delete' : ''
  const goesOn = !!kind && kind === h.kind && now - h.time < RUN_MS && h.at === h.values.length - 1 && h.at > 0
  if (goesOn) h.values[h.at] = f.value
  else {
    h.values.splice(h.at + 1)
    h.values.push(f.value)
    h.at++
  }
  h.kind = kind
  h.time = now
}

let stepping = false
/** Undo or redo inside one field; does nothing when there is nothing left. */
function stepField(f: Field, dir: 'undo' | 'redo') {
  const h = historyOf(f)
  const next = h.values[h.at + (dir === 'undo' ? -1 : 1)]
  if (next === undefined || f.readOnly || f.disabled) return
  h.at += dir === 'undo' ? -1 : 1
  h.kind = ''
  const win = f.ownerDocument.defaultView!
  const proto = f.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype
  // the prototype's setter: React compares with what it set through the element's own
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(f, next)
  stepping = true
  try {
    f.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: dir === 'undo' ? 'historyUndo' : 'historyRedo' }))
  } finally {
    stepping = false
  }
}

const ownsUndo = (f: Field) => !!databaseOf(f) || !!f.closest(HEAD_FIELDS) || (!!currentPlace() && !isTextIsland(f))
/** a field inside the page's text that is not a database (an equation): the editor's business */
const isTextIsland = (f: Field) => !!f.parentElement?.closest('[contenteditable="true"]') && !databaseOf(f)

// ---------------------------------------------------------------------------
// the listeners
// ---------------------------------------------------------------------------

const guarded = new WeakSet<Window>()

/** How long a list, a field or a save of the table left behind may still give the focus back to it. */
const RETURN_MS = 1000

/** Starts watching a window; once is enough, however many editors it has. */
export function watchDatabasePlace(win: Window & typeof globalThis = window): void {
  if (guarded.has(win)) return
  guarded.add(win)
  const doc = win.document
  /** a press or a key is being handled: a focus that moves now is moved by the person */
  let pressing: Element | null = null
  let keying = false
  const stop = (e: Event) => {
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  /** Text about to be changed although it does not have the focus. */
  const unfocusedText = (n: EventTarget | Node | null) => {
    const now = doc.activeElement
    return isText(n) && !(isText(now) && (now!.contains(n as Node) || elementOf(n)!.closest('[contenteditable]')!.contains(now)))
  }
  const inPlace = () => !!currentPlace() || gone
  const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void, capture = true) => win.addEventListener(type, fn, capture)

  on('pointerdown', (e) => {
    if (e.pointerType === 'touch') touched = databaseOf(e.target)
  })
  // mousedown and not pointerdown: a finger that only scrolls over a table does not move there
  on('mousedown', (e) => {
    const at = databaseOf(e.target)
    if (!at && elementOf(e.target)?.closest(OVER)) return
    const from = currentPlace()
    left = from && from !== at ? { from, at: Date.now() } : null
    if (at) {
      enter(at, elementOf(e.target))
      pressing = at
      // after the browser has put the focus where it wants it
      win.setTimeout(() => {
        pressing = null
        if (place === at) settle(true)
      }, 0)
      return
    }
    leaveDatabase()
  })
  on('focusin', (e) => {
    const text = isText(e.target) && textOf(doc, e.target)
    if (text) lastText = text
    const at = databaseOf(e.target)
    if (at) {
      if (!keying && left?.from === at && Date.now() - left.at < RETURN_MS) {
        // a list that closes, a field that saves: the person is somewhere else already
        const there = e.relatedTarget as HTMLElement | null
        if (there?.isConnected && databaseOf(there) !== at) there.focus({ preventScroll: true })
        return
      }
      return enter(at, elementOf(e.target))
    }
    if (!currentPlace()) return void (gone = false)
    // pressed in the table, and the browser gives the focus to the text around it
    if (pressing && isText(e.target)) return settle(true)
    if (isText(e.target) || !elementOf(e.target)?.closest(OVER)) leaveDatabase()
  })

  // The last to hear a key: what stands over the table, a canvas or the pen has taken its undo by then.
  const last = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return
    const at = currentPlace()
    const nowhere = e.target === doc.body || e.target === doc.documentElement
    if (isUndo(e)) {
      // nobody took it (a cell with nothing to undo, the row's text at its first state): not the browser either
      if (at || (gone && nowhere)) e.preventDefault()
      if (at && nowhere && !covered(at)) undoOf.get(at)?.(isRedo(e) ? 'redo' : 'undo')
      const text = !at && !gone && nowhere && !e.isComposing ? textOf(doc) : null
      if (text && !covered(text)) {
        e.preventDefault()
        textUndo.get(text)!(isRedo(e) ? 'redo' : 'undo')
      }
    }
    if (at && nowhere) settle()
  }
  on('keydown', (e) => {
    keying = true
    win.setTimeout(() => (keying = false), 0)
    win.removeEventListener('keydown', last)
    win.addEventListener('keydown', last)
    const at = currentPlace()
    if (isField(e.target)) {
      if (!isUndo(e) || e.isComposing || !ownsUndo(e.target)) return
      stop(e)
      // a cell's field with nothing typed in it: the step before it was opened (a new row opens its name by itself)
      const cell = isRedo(e) || !e.target.matches('[data-cell-input]') || (histories.get(e.target)?.at ?? 0) > 0 ? null : e.target.closest<HTMLElement>('[data-cell]')
      if (cell && at && undoOf.has(at) && databaseOf(cell) === at) {
        cell.focus({ preventScroll: true })
        return undoOf.get(at)!('undo')
      }
      return stepField(e.target, isRedo(e) ? 'redo' : 'undo')
    }
    if (!at || isText(e.target) || databaseOf(e.target) !== at) return
    // what is typed goes where the selection is, not where the focus is
    dropTextSelection(at)
    // "select all" would take the page around it
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') e.preventDefault()
  })
  on('beforeinput', (e) => {
    const history = e.inputType === 'historyUndo' || e.inputType === 'historyRedo'
    if (isField(e.target)) {
      if (!ownsUndo(e.target)) return
      if (!history) return void historyOf(e.target)
      stop(e)
      return stepField(e.target, e.inputType === 'historyUndo' ? 'undo' : 'redo')
    }
    if (inPlace() && unfocusedText(e.target)) return stop(e)
    // the browser's own undo, from its menu or with the focus on a button: the editor's instead
    const text = history && isText(e.target) ? textOf(doc, e.target) : null
    if (!text) return
    stop(e)
    if (!covered(text)) textUndo.get(text)!(e.inputType === 'historyUndo' ? 'undo' : 'redo')
  })
  on('input', (e) => {
    if (!stepping && isField(e.target) && ownsUndo(e.target)) recordInput(e.target, (e as InputEvent).inputType ?? '')
  })
  const clip = (e: ClipboardEvent) => inPlace() && unfocusedText(e.target) && stop(e)
  on('paste', clip)
  on('cut', clip)
}
