// "Export as PDF": print one element with print-only CSS (docs/adr/0307).
// Uses the browser's own print-to-PDF — no PDF library, nothing added to the bundle.
import '../print.css'
import { codeColors } from './codeColors'
import { mermaidIdle } from './mermaid'
import { printContentReady, setPrinting } from './printing'
import { publicChartsIdle } from './publicCharts'
import { dismissToast, toast } from './toast'
import { t } from '../i18n'

/** Longest wait for diagrams still rendering before the print dialog opens (docs/adr/2106-*). */
const DIAGRAM_WAIT_MS = 4_000
/** Longest wait for charts and query results that were never on screen (docs/adr/2783-*). */
const DATA_WAIT_MS = 10_000
/** A wait longer than this says what it waits for. */
const QUIET_MS = 400

/** between the click and the dialog: a second click does nothing */
let preparing = false
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

/**
 * Mark `el` as the element to print: it and its ancestors stay, everything else is hidden by
 * print.css, which applies under html.nd-printing only. Returns the function that undoes it.
 * The public page keeps its article marked while it is shown, so the browser's own Print command
 * (and a PDF printed without the button) gets the same result (docs/adr/2361-*).
 */
export function markPrintRoot(el: HTMLElement): () => void {
  const html = document.documentElement
  const marked: HTMLElement[] = []
  el.setAttribute('data-print-root', '')
  for (let cur = el.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
    cur.setAttribute('data-print-ancestor', '')
    marked.push(cur)
  }
  html.classList.add('nd-printing')
  return () => {
    html.classList.remove('nd-printing')
    el.removeAttribute('data-print-root')
    for (const m of marked) m.removeAttribute('data-print-ancestor')
  }
}

/**
 * Open the print dialog once diagrams have drawn, with `title` as the document title (the PDF file
 * name defaults to it); `done` runs when printing is over.
 */
export function printWhenReady(title?: string, done?: () => void): void {
  if (preparing) return
  preparing = true
  const root = document.querySelector('[data-print-root]')
  const prevTitle = document.title
  if (title) document.title = title
  let finished = false
  const cleanup = () => {
    if (finished) return
    finished = true
    document.title = prevTitle
    setPrinting(false)
    window.removeEventListener('afterprint', cleanup)
    done?.()
  }
  window.addEventListener('afterprint', cleanup)
  // Mermaid diagrams render asynchronously: wait (bounded) for any still in the queue, then let React
  // render windowed lists in full (beforeprint → flushSync) before the snapshot
  // (public pages' charts too, docs/adr/2440-*)
  const diagrams = Promise.race([Promise.all([mermaidIdle(), publicChartsIdle(), codeColors.idle()]), new Promise<void>((r) => window.setTimeout(r, DIAGRAM_WAIT_MS))])
  // Charts and query results load only near the screen: ask for all of them now, bounded as well.
  setPrinting(true)
  const data = root ? printContentReady(root, DATA_WAIT_MS) : Promise.resolve()
  const at = location.pathname
  void (async () => {
    let note: number | undefined
    const noteTimer = window.setTimeout(() => (note = toast({ message: t('exportPdf.preparing'), duration: 0 })), QUIET_MS)
    await Promise.all([diagrams, data])
    // two frames: a chart measures its box before it draws
    await frame()
    await frame()
    preparing = false
    window.clearTimeout(noteTimer)
    if (note !== undefined) dismissToast(note, 0)
    if (location.pathname !== at) return cleanup() // another page was opened meanwhile
    window.print()
    // Fallback for browsers that never fire afterprint (or whose print() does not block):
    // restore on the user's next interaction with the page.
    const onBack = () => {
      window.removeEventListener('pointermove', onBack)
      window.removeEventListener('keydown', onBack)
      window.setTimeout(cleanup, 300)
    }
    window.setTimeout(() => {
      window.addEventListener('pointermove', onBack, { once: true })
      window.addEventListener('keydown', onBack, { once: true })
    }, 500)
  })()
}

/** Print `el` alone: hide everything off its ancestor chain, then window.print(). */
export function printElement(el: HTMLElement | null, title?: string): void {
  if (!el || preparing) return
  printWhenReady(title, markPrintRoot(el))
}
