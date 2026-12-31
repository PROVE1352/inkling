// Quick notes (docs/adr/3043-*): a text box that opens from anywhere and saves when it closes. Each note is
// a page of its own in one private folder of the workspace.
import type { PageMetaDTO, WorkspaceDTO } from '@inkling/shared'
import { clientPageId, newClientKey } from '@inkling/shared'
import type { Doc } from 'yjs'
import { createPageNow, moveFiles } from '../api'
import { t } from '../i18n'
import { noteParts, seedDoc } from './offline/newPages'
import { quickFolderKey } from './offline/outbox'
import { getStore, offlineUser, outbox } from './offline/runtime'

export type NoteSaved = { wsId: string; pageId: string }

/** Where a note goes: the open workspace, else the last one used, else the first. A guest has no private section. */
export function noteWorkspace(workspaces: readonly WorkspaceDTO[] | undefined, open: string | undefined): WorkspaceDTO | undefined {
  const own = (workspaces ?? []).filter((w) => w.role !== 'guest')
  let last: string | null = null
  try {
    last = localStorage.getItem('inkling:lastWs')
  } catch {
    // first one then
  }
  return own.find((w) => w.id === open) ?? own.find((w) => w.id === last) ?? own.find((w) => !w.listing?.archived) ?? own[0]
}

/** The folder of the quick notes in the tree, if there is one yet. */
export function quickFolderOf(wsId: string, pages: readonly PageMetaDTO[] | undefined): PageMetaDTO | undefined {
  const user = offlineUser()
  if (!user || !pages) return undefined
  const ids = folderIds(user, wsId)
  return pages.find((p) => !p.deletedAt && p.scope === 'private' && ids.includes(p.id))
}

const folderIds = (user: string, wsId: string) => Array.from({ length: 10 }, (_, no) => clientPageId(user, quickFolderKey(wsId, no)))

/** The screens that are lists. A page is for reading and writing, and has pen mode, a large PDF and slides of its own. */
const LISTS = new Set(['', 'activity', 'due', 'later', 'threads', 'shared', 'tags'])
export function hasNoteButton(path: string, kindOf: (pageId: string) => string | undefined): boolean {
  const [, , , screen = '', id = ''] = path.split('/')
  return screen === 'p' ? kindOf(id) === 'folder' : LISTS.has(screen)
}

/** A page that stands in the folder of the quick notes. */
export function isQuickNote(page: Pick<PageMetaDTO, 'workspaceId' | 'parentId' | 'kind' | 'scope'>): boolean {
  const user = offlineUser()
  return !!user && !!page.parentId && page.kind === 'doc' && page.scope === 'private' && folderIds(user, page.workspaceId).includes(page.parentId)
}

/**
 * Adds a note to the end of another page. The note itself stays (the caller trashes it): a lost answer in between
 * leaves it in both places, and doing it again adds nothing, because the paragraphs keep their ids. Its pictures and
 * files belong to the other page from then on: with the note in the trash nobody would be shown them.
 */
export async function addNoteTo(note: Pick<PageMetaDTO, 'id' | 'title'>, target: string): Promise<void> {
  const [{ withLivePage }, { append, missingBlocks, startsWith, hasBlock }, { paragraph }] = await Promise.all([
    import('./offline/upload'),
    import('./offline/revive'),
    import('./offline/newPages'),
  ])
  await withLivePage(note.id, async (from) => {
    await withLivePage(target, (to) => {
      const titleId = `${note.id}-t`
      const title = note.title && !startsWith(from, note.title.replace(/…$/, '')) && !hasBlock(to, titleId) ? [paragraph(note.title, titleId)] : []
      append(to, [...title, ...missingBlocks(from, to)])
    })
    const ids = filesIn(from)
    if (ids.length) await moveFiles(ids, note.id, target)
  })
}

/** The uploads a document shows or links to. */
export function filesIn(doc: Doc): string[] {
  return [...new Set([...doc.getXmlFragment('document').toString().matchAll(/\/files\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/g)].map((m) => m[1]))]
}

/** A note that could not be kept on this device is sent from here; the same one again after a failure. */
let direct: { text: string; key: string; doc: Doc } | null = null

/**
 * Saves the text as a note and returns once it is safe: on this device (it goes up by itself), or, where the
 * device keeps nothing, on the server. Null for a text without a word. Throws when neither has it.
 */
export async function saveNote(wsId: string, text: string, pages: readonly PageMetaDTO[]): Promise<NoteSaved | null> {
  const note = noteParts(text)
  if (!note) return null
  if (offlineUser() && (await getStore())) {
    const parentId = await outbox.quickFolder(wsId, pages, t('quick.folder'))
    const page = await outbox.create({ wsId, kind: 'doc', scope: 'private', parentId, title: note.title, lines: note.lines, dropSnapshot: DRAFT_KEY })
    if (page) {
      void outbox.run()
      return { wsId, pageId: page.id }
    }
  }
  if (direct?.text !== text) direct = { text, key: newClientKey(), doc: seedDoc(note.lines) }
  const { key, doc } = direct
  let folder: PageMetaDTO
  for (let no = 0; ; no++) {
    folder = await createPageNow({ workspaceId: wsId, kind: 'folder', scope: 'private', title: t('quick.folder'), clientKey: quickFolderKey(wsId, no) })
    if (!folder.deletedAt && folder.scope === 'private') break
  }
  const page = await createPageNow({ workspaceId: wsId, kind: 'doc', scope: 'private', parentId: folder.id, title: note.title, clientKey: key })
  if (note.lines.length) {
    const [{ withLivePage }, { append, missingBlocks }] = await Promise.all([import('./offline/upload'), import('./offline/revive')])
    await withLivePage(page.id, (live) => append(live, missingBlocks(doc, live)))
  }
  direct = null
  return { wsId, pageId: page.id }
}

/** Whether the server has the note in full, after giving it a moment. */
export async function noteUploaded(pageId: string, ms = 2000): Promise<boolean> {
  for (const end = Date.now() + ms; outbox.has(pageId); ) {
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 80))
  }
  return true
}

// The text while it is being written. In this tab at once, so a reload or a lost session does not take it, and on
// this device a moment later where it may keep things, so it is there after the phone has closed the app.
const DRAFT = 'inkling:quick-note' // logging out removes it (useLogout)
const DRAFT_KEY = 'quick-draft'
let timer: ReturnType<typeof setTimeout> | undefined

export function keepDraft(text: string): void {
  const user = offlineUser() ?? ''
  try {
    if (text) sessionStorage.setItem(DRAFT, JSON.stringify({ user, text }))
    else sessionStorage.removeItem(DRAFT)
  } catch {
    // the box still has it
  }
  clearTimeout(timer)
  timer = setTimeout(() => void toDevice(text), text ? 400 : 0)
}

async function toDevice(text: string): Promise<void> {
  const store = await getStore()
  const user = offlineUser()
  if (store && user) await store.putSnapshot(user, DRAFT_KEY, text).catch(() => {})
}

/** The phone is about to put the app away: do not wait for the timer. */
export function flushDraft(text: string): void {
  clearTimeout(timer)
  void toDevice(text)
}

export async function readDraft(): Promise<string> {
  const user = offlineUser() ?? ''
  try {
    const v = JSON.parse(sessionStorage.getItem(DRAFT) ?? 'null') as { user?: string; text?: string } | null
    if (v?.text && v.user === user) return v.text
  } catch {
    // none
  }
  const store = await getStore()
  return (store && user && (await store.getSnapshot<string>(user, DRAFT_KEY).catch(() => null))) || ''
}
