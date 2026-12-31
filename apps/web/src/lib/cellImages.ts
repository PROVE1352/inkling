// Pictures in table cells (docs/adr/2953-*): pasted, dropped on the cell, or chosen from the slash menu.
// Part of the editor chunk.
//
// BlockNote puts every pasted or dropped file in a block of its own, which for a cell is below the table.
// Here image files whose caret or drop point is in a cell go into that cell; every other file, and every
// place outside a table, stays BlockNote's.
//
// The document gets the picture when the upload is done, in one undo step. Until then only this screen
// shows a note at the place: an unfinished upload leaves nothing behind for others, and a closed tab no
// empty picture. The place is kept with BlockNote's `trackPosition`, which also survives what other
// people write meanwhile.
import { createExtension, trackPosition } from '@blocknote/core'
import { INLINE_IMAGE_TYPE, inlineImageSrc } from '@inkling/shared'
import type { InklingEditor } from '../components/CollabEditor'
import { t } from '../i18n'
import { filterUploadable } from './fileDrop'
import { toast } from './toast'
import { stopUndoCapture } from './undoCap'

type PMNode = { type: { name: string }; nodeSize: number }
type ResolvedPos = { pos: number; depth: number; parent: PMNode & { content: { size: number } }; node(depth: number): PMNode; start(depth: number): number }
type Tr = { insert(pos: number, node: unknown): Tr }
type View = {
  state: {
    doc: { content: { size: number }; resolve(pos: number): ResolvedPos; nodeAt(pos: number): PMNode | null }
    selection: { from: number; to: number; $from: ResolvedPos; $to: ResolvedPos }
    schema: { nodes: Record<string, { create(attrs: Record<string, unknown>): unknown }> }
    tr: Tr
  }
  dom: HTMLElement
  dispatch(tr: Tr): void
  posAtCoords(at: { left: number; top: number }): { pos: number } | null
  posAtDOM(node: Node, offset: number): number
  coordsAtPos(pos: number): { left: number; right: number; top: number; bottom: number }
}
type Picture = { url: string; name: string }

const viewOf = (editor: InklingEditor) => editor.prosemirrorView as unknown as View | undefined
const isCellText = ($pos: ResolvedPos) => $pos.parent.type.name === 'tableParagraph'

/** Where the caret is in a table cell (the end of what is selected in it), else null. */
export function caretInCell(editor: InklingEditor): number | null {
  const sel = viewOf(editor)?.state.selection
  return sel && isCellText(sel.$from) && sel.$from.start(sel.$from.depth) === sel.$to.start(sel.$to.depth) ? sel.to : null
}

// ---------------------------------------------------------------------------
// what the clipboard holds
// ---------------------------------------------------------------------------

type Clipboard = { types: readonly string[]; files: ArrayLike<File>; getData(type: string): string }

/** Every file is an image: others keep what happens to them today. */
export function onlyImages(files: ArrayLike<File> | null | undefined): File[] | null {
  const list = Array.from(files ?? [])
  return list.length > 0 && list.every((f) => f.type.startsWith('image/')) ? list : null
}

/** The pictures of copied image blocks, when nothing else was copied with them. */
export function copiedPictures(html: string, parse: (html: string) => Document): Picture[] | null {
  const blocks = Array.from(parse(html).querySelectorAll<HTMLElement>('[data-content-type]'))
  if (!blocks.length || blocks.some((b) => b.dataset.contentType !== 'image' || !inlineImageSrc(b.dataset.url))) return null
  return blocks.map((b) => ({ url: b.dataset.url!, name: b.dataset.caption || b.dataset.name || '' }))
}

/**
 * What a paste into a cell puts there as pictures: image files, or image blocks copied in Inkling. Null:
 * the paste is text (a range copied in Excel comes with a picture of itself) or something else.
 */
export function picturesToPaste(data: Clipboard, parse: (html: string) => Document): { files: File[] } | { pictures: Picture[] } | null {
  if (data.types.includes('blocknote/html')) {
    const pictures = copiedPictures(data.getData('blocknote/html'), parse)
    return pictures && { pictures }
  }
  const files = onlyImages(data.files)
  if (!files || data.types.includes('vscode-editor-data')) return null
  // files copied in a file manager can bring their names as text
  const names = new Set(files.map((f) => f.name))
  const text = data.getData('text/plain').split(/[\r\n]+/).filter((l) => l.trim())
  if (text.some((l) => !names.has(l.trim()))) return null
  // "Copy image" in a browser: `<img src=…>` and nothing to read
  const html = text.length ? '' : data.getData('text/html')
  return html && parse(html).body.textContent?.trim() ? null : { files }
}

// ---------------------------------------------------------------------------
// into the cell
// ---------------------------------------------------------------------------

function insertPictures(editor: InklingEditor, pos: number, pictures: Picture[]): number {
  const view = viewOf(editor)!
  // an undo step of its own: ⌘Z takes the picture away and nothing that was typed
  stopUndoCapture(editor)
  let at = pos
  let tr = view.state.tr
  for (const p of pictures) tr = tr.insert(at++, view.state.schema.nodes[INLINE_IMAGE_TYPE].create(p))
  view.dispatch(tr)
  stopUndoCapture(editor)
  return at
}

/** A note over the page at the place the picture will have, moved along while the page changes. */
function showUploading(view: View, place: () => number | null, name: string): () => void {
  const host = view.dom.parentElement
  if (!host) return () => undefined
  const note = document.createElement('div')
  note.className = 'nd-cell-upload'
  note.setAttribute('role', 'status')
  note.textContent = t('cellImage.uploading', { name })
  host.appendChild(note)
  let frame = 0
  const follow = () => {
    const pos = view.dom.isConnected ? place() : null
    note.hidden = pos === null
    if (pos !== null) {
      const at = view.coordsAtPos(pos)
      const box = (note.offsetParent ?? host).getBoundingClientRect()
      note.style.transform = `translate(${Math.round(at.left - box.left)}px, ${Math.round(at.top - box.top)}px)`
    }
    frame = requestAnimationFrame(follow)
  }
  follow()
  return () => {
    cancelAnimationFrame(frame)
    note.remove()
  }
}

/** Uploads image files and puts them in the cell at `pos`, one after the other. */
export async function addPicturesToCell(editor: InklingEditor, pos: number, picked: File[]): Promise<void> {
  const files = filterUploadable(picked, true)
  const view = viewOf(editor)
  const upload = (editor as unknown as { uploadFile?: (file: File) => Promise<unknown> }).uploadFile
  if (!files.length || !view || !upload) return
  let tracked = trackPosition(editor, pos)
  const place = (): number | null => {
    try {
      const at = tracked()
      return at >= 0 && at <= view.state.doc.content.size && isCellText(view.state.doc.resolve(at)) ? at : null
    } catch {
      return null // the cell is gone
    }
  }
  for (const [i, file] of files.entries()) {
    const done = showUploading(view, place, file.name)
    let url: string | null = null
    try {
      const answer = await upload(file)
      url = typeof answer === 'string' ? answer : null
    } catch {
      // said below
    } finally {
      done()
    }
    if (!url) {
      const rest = files.slice(i)
      toast({
        message: t('fileDrop.uploadFailed', { name: file.name }),
        actionLabel: t('common.retry'),
        onAction: () => {
          const at = place()
          if (at !== null) void addPicturesToCell(editor, at, rest)
        },
      })
      return
    }
    const at = view.dom.isConnected && editor.isEditable ? place() : null
    if (at === null) {
      toast({ message: t('cellImage.noPlace', { name: file.name }) })
      return
    }
    tracked = trackPosition(editor, insertPictures(editor, at, [{ url, name: file.name }]))
  }
}

/** Paste handler step: true when the paste went into the caret's cell as pictures. */
export function pastePicturesInCell(event: ClipboardEvent, editor: InklingEditor): boolean {
  const at = event.clipboardData && editor.isEditable ? caretInCell(editor) : null
  if (at === null) return false
  const found = picturesToPaste(event.clipboardData!, (html) => new DOMParser().parseFromString(html, 'text/html'))
  if (!found) return false
  event.preventDefault()
  if ('files' in found) void addPicturesToCell(editor, at, found.files)
  else insertPictures(editor, at, found.pictures)
  return true
}

/** Slash menu: the image item inside a cell opens the file dialog and puts the picture in the cell. */
export function pickPicturesForCell(editor: InklingEditor): void {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = 'image/*'
  input.multiple = true
  input.addEventListener('change', () => {
    const at = editor.isEditable ? caretInCell(editor) : null
    if (at !== null) void addPicturesToCell(editor, at, Array.from(input.files ?? []))
  })
  input.click()
}

/** The place in the cell of this editor's own table that `el`, the element under a drop, is in, else null. */
export function placeInCell(editor: InklingEditor, el: Node | null, x: number, y: number): number | null {
  const view = viewOf(editor)
  if (!view) return null
  const cell = (el?.nodeType === 1 ? (el as Element) : el?.parentElement)?.closest('td, th')
  if (!cell || !view.dom.contains(cell)) return null
  try {
    const within = ($pos: ResolvedPos) => {
      for (let d = $pos.depth; d > 0; d--) if (/^table(?:Cell|Header)$/.test($pos.node(d).type.name)) return $pos.start(d)
      return null
    }
    // a table drawn inside a block (a database view) is no cell of the document
    const own = within(view.state.doc.resolve(view.posAtDOM(cell, 0)))
    if (own === null) return null
    const at = view.posAtCoords({ left: x, top: y })
    const $at = at && view.state.doc.resolve(at.pos)
    if ($at && isCellText($at) && within($at) === own) return $at.pos
    // beside or below the text of the cell: at its end
    const text = view.state.doc.nodeAt(own)
    return text?.type.name === 'tableParagraph' ? own + text.nodeSize - 1 : null
  } catch {
    return null
  }
}

/** Image files dropped on a cell. A capture listener on the editor's element, before BlockNote's own drop. */
export function cellImages() {
  return createExtension(({ editor }: { editor: InklingEditor }) => ({
    key: 'inklingCellImages',
    mount: ({ dom, signal }: { dom: HTMLElement; signal: AbortSignal }) => {
      dom.addEventListener(
        'drop',
        (e) => {
          const files = editor.isEditable ? onlyImages(e.dataTransfer?.files) : null
          const at = files ? placeInCell(editor, e.target as Node | null, e.clientX, e.clientY) : null
          if (at === null) return
          e.preventDefault()
          e.stopPropagation()
          // the drop never reaches BlockNote's drop line: tell it that the drag is over
          dom.dispatchEvent(new Event('dragend', { bubbles: true }))
          void addPicturesToCell(editor, at, files!)
        },
        { capture: true, signal },
      )
    },
  }))()
}

/** Puts the caret behind a picture of this editor, so that Backspace takes it away once the viewer is closed. */
export function caretBehindPicture(editor: InklingEditor, img: HTMLElement): void {
  const view = viewOf(editor)
  const el = img.closest(`[data-inline-content-type="${INLINE_IMAGE_TYPE}"]`)
  if (!view || !el || el.closest('.ProseMirror') !== view.dom) return
  try {
    const pos = view.posAtDOM(el, 0)
    const at = [pos, pos - 1].find((p) => p >= 0 && view.state.doc.nodeAt(p)?.type.name === INLINE_IMAGE_TYPE)
    if (at !== undefined) (editor._tiptapEditor as unknown as { commands: { setTextSelection(p: number): boolean } }).commands.setTextSelection(at + 1)
  } catch {
    // redrawn meanwhile: the caret stays where the click put it
  }
}
