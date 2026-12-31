// Pages written on this device before the server knows of them (docs/adr/3041-*). Pure: no storage, no
// network. The record says what to ask the server for; the text is an ordinary device copy (pageCopy.ts)
// whose edits are all unsent. runtime.ts stores both together and makes the page once the server answers.
import * as Y from 'yjs'
import { isCanvas } from './reviveCanvas'
import type { PageMetaDTO, PageScope, UpdatePageInput } from '@inkling/shared'

export type NewPage = {
  /** clientPageId(user, key) (docs/adr/3040-*) */
  id: string
  key: string
  wsId: string
  /** a canvas only as a recovery item that became a page (docs/adr/3145-*) */
  kind: 'doc' | 'folder' | 'canvas'
  parentId: string | null
  /** the section it stands in, also under a parent */
  scope: PageScope
  title: string
  createdAt: number
  /** The server has the page; the record stays until it has the text too. */
  made?: true
  /** Changed before the server had the page and not part of the request that makes it (icon, width …). */
  later?: UpdatePageInput
  /** The folder of the quick notes: which one, counting up after a trashed one (docs/adr/3043-*). */
  folderNo?: number
  /** Deleted before the server had it: goes up as private and straight to the trash. When, and where it stood. */
  trashed?: { at: number; parentId: string | null; scope: PageScope }
  /** The server refuses it for now (a full workspace …): what it said. Tried again later. */
  refused?: string
  /** It fails on this page alone (an internal error): the others go on, this one is asked for again by itself. */
  failing?: true
}

/** The body a new page starts with, one paragraph per line, in the shape BlockNote writes (md/convert.ts). */
export function seedDoc(lines: string[], newId: () => string = blockId): Y.Doc {
  const doc = new Y.Doc()
  const group = new Y.XmlElement('blockGroup')
  group.insert(
    0,
    (lines.length ? lines : ['']).map((line) => paragraph(line, newId())),
  )
  doc.getXmlFragment('document').insert(0, [group])
  return doc
}

export function paragraph(line: string, id: string): Y.XmlElement {
  const p = new Y.XmlElement('paragraph')
  for (const [k, v] of [['backgroundColor', 'default'], ['textColor', 'default'], ['textAlignment', 'left']]) p.setAttribute(k, v)
  if (line) p.insert(0, [new Y.XmlText(line)])
  const box = new Y.XmlElement('blockContainer')
  box.setAttribute('id', id)
  box.insert(0, [p])
  return box
}

/** A random UUID; `crypto.randomUUID` is missing on a plain-http address. */
export function blockId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const s = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

/** Whether a document holds nothing anybody wrote. */
export function isBlank(doc: Y.Doc): boolean {
  if (isCanvas(doc)) return doc.getMap('cnodes').size === 0
  const frag = doc.getXmlFragment('document')
  const only = frag.length === 0 ? null : (frag.get(0) as Y.XmlElement)
  if (!only) return true
  // one empty paragraph is what the editor itself puts into a new page
  return only.length <= 1 && only.toString().replace(/<[^>]*>/g, '') === '' && !/<(?!\/?(?:blockgroup|blockcontainer|paragraph)\b)[a-z]/i.test(only.toString())
}

/** Without what the server cannot store: NUL characters, and halves of a character pair. */
export const clean = (s: string) => s.replace(/\0/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')

/**
 * What the record of a page says differently from the page the server has (made by a request whose answer was lost, and
 * changed here since). Under the same parent a page follows it, except that one written as private never goes shared.
 */
export function differences(n: NewPage, page: Pick<PageMetaDTO, 'title' | 'parentId' | 'scope' | 'deletedAt'>): UpdatePageInput | null {
  if (page.deletedAt) return null // the sync gate says so to whoever wrote on it
  const out: UpdatePageInput = {}
  if (n.title !== page.title) out.title = n.title
  const moved = n.parentId !== (page.parentId ?? null)
  if (moved) out.parentId = n.parentId
  if (n.scope !== page.scope && (moved || !n.parentId || n.scope === 'private')) out.scope = n.scope
  return Object.keys(out).length ? out : null
}

/** The row of a page that is only on this device, for the tree. */
function asPage(n: NewPage, pages: PageMetaDTO[]): PageMetaDTO {
  const at = new Date(n.createdAt).toISOString()
  const parent = n.parentId ? pages.find((p) => p.id === n.parentId) : undefined
  const last = pages.reduce((m, p) => (p.parentId === n.parentId ? Math.max(m, p.sortOrder) : m), 0)
  return {
    id: n.id,
    workspaceId: n.wsId,
    parentId: n.parentId,
    kind: n.kind,
    scope: parent?.scope ?? n.scope,
    title: n.title,
    icon: null,
    coverUrl: null,
    aliases: [],
    sortOrder: last + 1000,
    fullWidth: false,
    createdAt: at,
    updatedAt: at,
    deletedAt: null,
    ...(n.later as Partial<PageMetaDTO> | undefined),
  }
}

/** Parents before their subpages; else in the order they were made. */
export function inOrder(news: NewPage[]): NewPage[] {
  const left = [...news].sort((a, b) => a.createdAt - b.createdAt)
  const out: NewPage[] = []
  while (left.length) {
    const at = left.findIndex((n) => !left.some((o) => o !== n && o.id === n.parentId))
    // a circle cannot be made here, but must not hang either
    out.push(...left.splice(Math.max(at, 0), 1))
  }
  return out
}

/**
 * The tree of a workspace with the pages that are only on this device. The same array when there is
 * nothing to add or take out: the list keeps its ETag then (api.ts).
 */
export function withNewPages(wsId: string, pages: PageMetaDTO[], news: NewPage[]): PageMetaDTO[] {
  const mine = news.filter((n) => n.wsId === wsId && !n.made)
  if (!mine.length) return pages
  const ids = new Set(mine.map((n) => n.id))
  const out = pages.filter((p) => !ids.has(p.id))
  for (const n of inOrder(mine)) if (!n.trashed) out.push(asPage(n, out))
  return out
}

/** What the server's answer to making a page means for the page (docs/adr/3041-*). */
export type Refusal =
  /** no answer about this page: try again */
  | 'later'
  /** not there: the parent is gone, locked, published … → at the top of the private section */
  | 'place'
  /** not in this workspace at all */
  | 'out'
  /** anything else (full, blocked): stays here, said to the person, tried again later */
  | 'refused'

const NOT_ABOUT_THE_PAGE = new Set(['TWO_FACTOR_REQUIRED', 'CONSENT_REQUIRED'])
const NO_ACCESS = new Set(['FORBIDDEN', 'NOT_FOUND', 'GUEST_OUTSIDE', 'OUT_OF_RANGE', 'CLIENT_KEY_USED'])
const BAD_PLACE = new Set(['VALIDATION', 'FORBIDDEN', 'PAGE_LOCKED', 'GUEST_OUTSIDE', 'NOT_FOUND'])

export function readRefusal(err: { status?: number; code?: string } | null, hasPlace: boolean): Refusal {
  const status = err?.status ?? 0
  const code = err?.code ?? ''
  if (status < 400 || status === 401 || status === 408 || status === 429 || status >= 500 || NOT_ABOUT_THE_PAGE.has(code)) return 'later'
  if (hasPlace && BAD_PLACE.has(code)) return 'place'
  if (NO_ACCESS.has(code)) return 'out'
  return 'refused'
}

/** The title of a quick note is its first line; what else there is becomes the body. */
export const NOTE_TITLE_MAX = 80
export function noteParts(text: string): { title: string; lines: string[] } | null {
  const lines = clean(text).replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd())
  while (lines.length && !lines[0].trim()) lines.shift()
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
  if (!lines.length) return null
  const first = Array.from(lines[0].trim())
  // a first line that does not fit a title is text: it stays in the body in full
  if (first.length > NOTE_TITLE_MAX) return { title: first.slice(0, NOTE_TITLE_MAX - 1).join('').trimEnd() + '…', lines }
  const rest = lines.slice(1)
  while (rest.length && !rest[0].trim()) rest.shift()
  return { title: first.join(''), lines: rest }
}
