// The parts of a files cell (docs/adr/2952-*) that need no React: which files a paste brings, where it goes, and the
// value the next change starts from.
import { FILES_MAX, fileItems, type FileItem } from '@inkling/shared'

/**
 * The files of a paste, or none when it is a piece of a spreadsheet: Excel puts a picture of the copied cells next to
 * their text, and the text is what was meant.
 */
export function pastedFiles(dt: Pick<DataTransfer, 'files' | 'getData'> | null): File[] {
  const files = Array.from(dt?.files ?? [])
  if (!dt || !files.length) return []
  if (/<table[\s>]/i.test(dt.getData('text/html')) || /\t/.test(dt.getData('text/plain'))) return []
  return files
}

/** What a cell stores: the list, or null when nothing is left. */
export const cellValue = (items: FileItem[]): FileItem[] | null => (items.length ? items : null)

export function withFiles(items: FileItem[], added: FileItem[]): FileItem[] {
  return fileItems([...items, ...added])
}

/** Back where it was, unless it is there again. */
export function withFileAt(items: FileItem[], file: FileItem, at: number): FileItem[] {
  if (items.length >= FILES_MAX || items.some((f) => f.url === file.url)) return items
  return [...items.slice(0, at), file, ...items.slice(at)]
}

/**
 * The files of the cell now, for a change that starts from them. An upload takes a while and two changes may follow each
 * other faster than the screen: a value just sent counts until the cell shows something else than before.
 */
export function createLatest() {
  let shown: FileItem[] = []
  let sent: { from: string; to: FileItem[] } | null = null
  return {
    show(items: FileItem[]) {
      shown = items
      if (sent && JSON.stringify(items) !== sent.from) sent = null
    },
    now: () => sent?.to ?? shown,
    send(items: FileItem[]) {
      sent = { from: JSON.stringify(shown), to: items }
    },
  }
}

/** A cell this person has changed: shared by everything that draws it, and kept while it is scrolled out of sight. */
export interface ChangedCell {
  latest: ReturnType<typeof createLatest>
  /** files not up yet */
  waiting: number
  queue: Promise<void>
  /** told when `waiting` changes */
  watchers: Set<() => void>
}
const changed = new Map<string, ChangedCell>()

export const changedCell = (key: string): ChangedCell | undefined => changed.get(key)

/** The state of a cell from its first change on. */
export function changeCell(key: string, shown: FileItem[]): ChangedCell {
  let c = changed.get(key)
  if (!c) {
    c = { latest: createLatest(), waiting: 0, queue: Promise.resolve(), watchers: new Set() }
    c.latest.show(shown)
    changed.set(key, c)
  }
  return c
}

type Taker = (files: File[]) => void
interface Place {
  /** the cell's own box */
  root: HTMLElement
  /** its open list, which is not inside the cell in the DOM */
  popup: () => HTMLElement | null
  take: Taker
}
const places = new Set<Place>()

/**
 * The cell a paste is for: the one it happens in (or whose list is open), else the one chosen cell of a table. Null leaves
 * it to whoever else listens, the table's own paste among them.
 */
export function placeOfPaste(target: EventTarget | null, all: Iterable<Place>, doc: Pick<Document, 'body' | 'querySelectorAll'>): Place | null {
  const at = target as HTMLElement | null
  if (!at || at.tagName === 'INPUT' || at.tagName === 'TEXTAREA' || at.isContentEditable) return null
  const list = [...all]
  const own = list.find((p) => p.root.contains(at) || p.popup()?.contains(at)) ?? list.find((p) => at === doc.body && p.popup())
  if (own) return own
  const chosen = doc.querySelectorAll<HTMLElement>('[role="gridcell"][aria-selected="true"]')
  if (chosen.length !== 1) return null
  const cell = chosen[0]
  if (at !== doc.body && !cell.closest('[role="grid"]')?.contains(at)) return null
  return list.find((p) => cell.contains(p.root)) ?? null
}

function onPaste(e: ClipboardEvent) {
  const files = pastedFiles(e.clipboardData)
  if (!files.length) return
  const place = placeOfPaste(e.target, places, document)
  if (!place) return
  // before the table's paste, the page editor's and the app's
  e.preventDefault()
  e.stopImmediatePropagation()
  place.take(files)
}

/** One listener for all cells: a table draws hundreds. */
export function listenForPaste(place: Place): () => void {
  if (!places.size) document.addEventListener('paste', onPaste, true)
  places.add(place)
  return () => {
    places.delete(place)
    if (!places.size) document.removeEventListener('paste', onPaste, true)
  }
}

/** The system's file dialog. The field is on the page until it answers: a phone drops the choice of a detached one. */
export function pickFiles(accept: string, take: Taker): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = accept
  input.style.display = 'none'
  const done = () => input.remove()
  input.addEventListener('change', () => {
    const files = Array.from(input.files ?? [])
    done()
    if (files.length) take(files)
  })
  input.addEventListener('cancel', done)
  document.body.appendChild(input)
  input.click()
}
