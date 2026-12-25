// pdf.js behind the PDF preview (docs/adr/2480-*, 2483-*). This module is the lazy pdf.js chunk: only a
// PDF preview that starts loading imports it, so pages without a PDF never fetch pdf.js or its worker.
//
// - pdf.js's legacy build (polyfilled; the modern build uses Promise.try, Map.getOrInsertComputed,
//   Math.sumPrecise and Uint8Array.toHex/fromBase64 without polyfills).
// - The worker, cMaps, standard fonts, wasm decoders and ICC profiles are same-origin files of the build
//   (vite.config.ts `inkling-pdfjs-assets`, under assets/lazy/pdfjs-<version>/): no CDN.
// - One worker for every PDF in the tab. Loaded documents are shared by address and kept 15 s after the
//   last preview lets go (a block's node view is rebuilt on every change of its props); a download whose
//   last preview went away is cancelled after 1.5 s. The worker goes when the
//   last document has been destroyed.
// - Nothing in a PDF runs: the core API has no scripting (that is the viewer's sandbox, not shipped),
//   XFA stays off, no annotation layer (no forms, no attachments, no actions); links are read from the
//   annotations and filtered in lib/pdfPreview.ts.
import {
  getDocument,
  GlobalWorkerOptions,
  InvalidPDFException,
  PasswordException,
  PDFDataRangeTransport,
  PDFWorker,
  TextLayer,
  version,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { PdfRanges, PdfResponseError, RANGE_CHUNK_BYTES } from '../../lib/pdfRanges'

export { TextLayer, version }
export type { PDFDocumentProxy }
export type { PDFPageProxy, RenderTask } from 'pdfjs-dist/legacy/build/pdf.mjs'

/** Where the build puts pdf.js's data files (keep in sync with vite.config.ts). */
const DATA = `${import.meta.env.BASE_URL}assets/lazy/pdfjs-${version}/`

/**
 * Images larger than this many pixels are left out of the page (pdf.js `maxImageSize`): 2^26 px is a
 * 600 dpi scan of an A4 page with room to spare, and 256 MiB once decoded.
 */
const MAX_IMAGE_PIXELS = 2 ** 26
/**
 * Decoded images over this many bytes (2^26 = 64 MiB, 16.7 M px) are scaled down in the worker before
 * they reach the page (pdf.js `canvasMaxAreaInBytes`; -1 would probe the browser's canvas limit instead).
 */
const MAX_IMAGE_AREA_BYTES = 2 ** 26

GlobalWorkerOptions.workerSrc = workerUrl

let worker: PDFWorker | null = null
function sharedWorker(): PDFWorker {
  if (!worker || worker.destroyed) worker = new PDFWorker()
  return worker
}

export type LoadError = 'password' | 'invalid' | 'missing' | 'network' | 'other'

export function errorKind(e: unknown): LoadError {
  if (e instanceof PasswordException) return 'password'
  if (e instanceof InvalidPDFException) return 'invalid'
  if (e instanceof PdfResponseError) return e.status === 404 || e.status === 403 ? 'missing' : 'network'
  const name = (e as { name?: string } | null)?.name
  if (name === 'PasswordException') return 'password'
  if (name === 'InvalidPDFException') return 'invalid'
  if (name === 'ResponseException') return 'network'
  if (e instanceof TypeError) return 'network'
  return 'other'
}

type Progress = (loaded: number, total: number) => void
type Entry = {
  ranges: PdfRanges
  task?: PDFDocumentLoadingTask
  promise: Promise<PDFDocumentProxy>
  loaded: boolean
  closed: boolean
  refs: number
  listeners: Set<Progress>
  /** told once when the server refuses a part of a document that was already open */
  lost: Set<(e: unknown) => void>
  last: { loaded: number; total: number }
  timer?: ReturnType<typeof setTimeout>
}
const docs = new Map<string, Entry>()
/** How long a loaded document no preview uses stays open. */
const KEEP_MS = 15_000
/** How long a download nobody waits for goes on (covers a node view rebuilt in the same moment). */
const ABORT_MS = 1_500

/** Stops a document's requests and destroys it, then the worker if nothing else uses it. */
function drop(e: Entry): void {
  e.closed = true
  e.ranges.stop()
  void Promise.resolve(e.task?.destroy())
    .catch(() => {})
    .then(() => {
      if (docs.size === 0 && worker) {
        worker.destroy()
        worker = null
      }
    })
}

/** pdf.js asks for the parts it needs here; lib/pdfRanges.ts fetches them (docs/adr/2801-*). */
class Transport extends PDFDataRangeTransport {
  constructor(
    total: number,
    first: Uint8Array,
    private readonly entry: Entry,
    private readonly onLost: (e: unknown) => void,
  ) {
    super(total, first)
  }
  override requestDataRange(begin: number, end: number): void {
    this.entry.ranges.part(begin, end).then(
      (data) => {
        if (data && !this.entry.closed) this.onDataRange(begin, data)
      },
      (e) => this.onLost(e),
    )
  }
}

async function open(url: string, e: Entry): Promise<PDFDocumentProxy> {
  const { data, total } = await e.ranges.first()
  if (e.closed) throw new Error('closed')
  e.last = { loaded: data.length, total }
  // Only what is looked at: the end of the file (its table of contents) and the parts of the pages drawn.
  // A small file, or an answer without ranges, is here whole already.
  const source =
    data.length >= total
      ? { data }
      : {
          range: new Transport(total, data, e, (err) => {
            if (e.closed) return // every part that was waited for says so
            // The file is gone or no longer ours: whoever shows it says so, and the next opening asks anew
            if (docs.get(url) === e) docs.delete(url)
            e.lost.forEach((l) => l(err))
            drop(e)
          }),
        }
  e.task = getDocument({
    ...source,
    worker: sharedWorker(),
    rangeChunkSize: RANGE_CHUNK_BYTES,
    disableStream: true,
    disableAutoFetch: true,
    cMapUrl: `${DATA}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${DATA}standard_fonts/`,
    wasmUrl: `${DATA}wasm/`,
    iccUrl: `${DATA}iccs/`,
    enableXfa: false,
    maxImageSize: MAX_IMAGE_PIXELS,
    canvasMaxAreaInBytes: MAX_IMAGE_AREA_BYTES,
    // pages are drawn on this thread (the renderer worker is another file and another CSP question)
    disableWorkerRendering: true,
    stopAtErrors: false,
    verbosity: 0,
  })
  const doc = await e.task.promise
  e.ranges.opened()
  return doc
}

/**
 * Opens (or shares) the document at `url`. `onProgress` gets the bytes received; `total` is 0 until the
 * server said it. `onLost` is called when the server later refuses a part. Every acquire needs one release().
 */
export function acquire(url: string, onProgress?: Progress, onLost?: (e: unknown) => void): Promise<PDFDocumentProxy> {
  let e = docs.get(url)
  if (!e) {
    const created: Entry = {
      ranges: new PdfRanges(url, (loaded) => {
        created.last = { loaded, total: created.last.total }
        created.listeners.forEach((l) => l(loaded, created.last.total))
      }),
      promise: undefined as never,
      loaded: false,
      closed: false,
      refs: 0,
      listeners: new Set(),
      lost: new Set(),
      last: { loaded: 0, total: 0 },
    }
    // a refusal while opening (the parts after the first) ends the opening too: pdf.js would wait for good
    const refused = new Promise<never>((_, reject) => created.lost.add(reject))
    created.promise = Promise.race([open(url, created), refused])
    created.promise.then(
      () => {
        created.loaded = true
      },
      () => {
        // a failed load is not kept: the next acquire tries again
        if (docs.get(url) === created) docs.delete(url)
        drop(created)
      },
    )
    docs.set(url, created)
    e = created
  }
  if (e.timer) {
    clearTimeout(e.timer)
    e.timer = undefined
  }
  e.refs++
  if (onLost) e.lost.add(onLost)
  if (onProgress) {
    e.listeners.add(onProgress)
    onProgress(e.last.loaded, e.last.total)
  }
  return e.promise
}

export function release(url: string, onProgress?: Progress, onLost?: (e: unknown) => void): void {
  const e = docs.get(url)
  if (!e) return
  if (onLost) e.lost.delete(onLost)
  if (onProgress) e.listeners.delete(onProgress)
  e.refs = Math.max(0, e.refs - 1)
  if (e.refs > 0 || e.timer) return
  const close = () => {
    if (docs.get(url) !== e || e.refs > 0) return
    docs.delete(url)
    drop(e)
  }
  // still downloading: stop the transfer soon (a node view rebuilt in the same moment takes it over)
  e.timer = setTimeout(close, e.loaded ? KEEP_MS : ABORT_MS)
}

/** How long the document at `url` still waits because the server asked for it, in ms. */
export const waitingFor = (url: string): number => docs.get(url)?.ranges.waiting ?? 0

/** Open documents and whether the worker is up: read by the browser check (docs/adr/2483-*). */
;(globalThis as { __inklingPdfStats?: () => { docs: number; worker: boolean } }).__inklingPdfStats = () => ({
  docs: docs.size,
  worker: !!worker && !worker.destroyed,
})
