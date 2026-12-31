import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import * as Y from 'yjs'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { BlockNoteSchema, type BlockNoteEditor } from '@blocknote/core'
import { en as bnEn, ko as bnKo } from '@blocknote/core/locales'
import { useCreateBlockNote } from '@blocknote/react'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/mantine/style.css'
import type { UserDTO } from '@inkling/shared'
import { uploadFile } from '../api'
import { noticeSecretFile, noticeSecretPaste } from '../lib/aiAsk'
import { userColor } from '../lib/colors'
import { nothingToShow } from '../lib/offline/decide'
import { useOfflineStatus } from '../lib/offline/runtime'
import { useCollabDoc, type BlockedReason } from '../lib/useCollabDoc'
import { useReopen } from './useReopen'
import { capUndoHistory } from '../lib/undoCap'
import { pinAnchor } from '../lib/pinAnchor'
import { revealBlock } from '../lib/headingFolds'
import { inklingShortcuts, useEditorPaletteCommands } from '../lib/shortcuts/editorKeys'
import { tableQuickInput } from '../lib/tableQuickInput'
import { tableSelectAll } from '../lib/tableSelectAll'
import { selectPickerGuard } from '../lib/selectPickerGuard'
import { databaseEntry } from '../lib/databaseKeys'
import { editableLinkAuxClick, editorLinkClick, internalLinkClick } from '../lib/internalLinks'
import { useTheme } from '../lib/theme'
import { editorSchemaSpecs, pageEmbedSpec } from './blocks/PageEmbed'
import { QueryBlockPortals } from './blocks/QueryBlock'
import { MermaidPortals, mermaidCodeBlockSpec } from './blocks/MermaidBlock'
import { useSectionLinkJump } from '../lib/sectionLinks'
import { handleUrlPaste } from './blocks/LinkEmbed'
import { pasteOptions } from '../lib/paste/markdownNotation'
import { withInklingPaste } from '../lib/paste/pasteMarkdown'
import { useDisabledFeatures } from './quota/features'
import { columnsExtension, pasteFlatInColumn } from './blocks/Columns'
import { BlockSideMenu } from './blocks/BlockMenu'
import { LiveDatabasesContext } from './collection/embedContext'
import { EditorComments } from './editorComments'
import { FormatBar } from './FormatBar'
import type { CollabUser } from './OnlineUsers'
import { WikilinkMenu } from './WikilinkMenu'
import { MentionMenu } from './MentionMenu'
import { SlashMenu } from './SlashMenu'
import { createZoomableImageSpec } from './imageViewer/zoomableImage'
import { CELL_IMAGE_SELECTOR, imageTarget, openFromImage } from './imageViewer/openImageViewer'
import { caretBehindPicture, cellImages, pastePicturesInCell } from '../lib/cellImages'
import { PdfPortals, pdfFileSpec } from './pdfPreview/PdfFileBlock'
import { getLocale, t, useT } from '../i18n'

/** BlockNote's dictionary for the app locale, with our own empty-block hint (BlockNote's Korean one
 *  repeats "입력" three times) and the name and key of inline code, which it leaves at "code" without a
 *  key. Block-type hints (heading, list) stay BlockNote's. */
function editorDictionary() {
  const base = getLocale() === 'ko' ? bnKo : bnEn
  return {
    ...base,
    placeholders: { ...base.placeholders, default: t('editor.placeholder') },
    formatting_toolbar: { ...base.formatting_toolbar, code: { tooltip: t('cmd.inlineCode'), secondary_tooltip: 'Mod+E' } },
    // BlockNote's Korean says "행 제목" / "열 제목", which reads as the name of a row
    drag_handle: { ...base.drag_handle, header_row_menuitem: t('blockMenu.headerRow'), header_column_menuitem: t('blockMenu.headerColumn') },
  }
}

// Loose type so parents (PageView etc.) can share the editor instance
export type InklingEditor = BlockNoteEditor<any, any, any>

/** The awareness `user` field: BlockNote's name + colour, plus the account id (docs/adr/1846-*). */
function awarenessUser(me: UserDTO): { name: string; color: string } {
  const user = { name: me.name, color: userColor(me.id), id: me.id }
  return user
}

export type ConnStatus = 'connected' | 'connecting' | 'disconnected'

export type CollabState = {
  status: ConnStatus
  synced: boolean
  users: CollabUser[]
  /**
   * Scope the server granted this connection ('read-write' by default; 'readonly' e.g. on a page
   * locked for the caller). Undefined until authenticated. Edits on a read-only connection are
   * dropped by the server, so the editor must not be editable then.
   */
  scope?: string
  /**
   * The server took this connection as read-only because the page holds a node type this build does not
   * know (docs/adr/2425-*): the schema it needs. The editor shows its own banner, not the lock banner.
   */
  schemaNeeds?: number
}

// One spec list for this schema and the page-embed viewer's (editorSchemaSpecs, docs/adr/1539-*):
// the custom nodes share their configs with the server schema (@inkling/shared, docs/adr/1500-*),
// so server reads keep them. Here pageEmbed renders the target body and code blocks in language
// `dataview` render live query results (docs/QUERY.md), in language `mermaid` a diagram (docs/adr/2104-*),
// images carry a "View larger" button (docs/adr/2386-*) and PDF file blocks a preview (docs/adr/2480-*).
const schema = BlockNoteSchema.create(
  editorSchemaSpecs({ pageEmbed: pageEmbedSpec, codeBlock: mermaidCodeBlockSpec, image: createZoomableImageSpec(), file: pdfFileSpec }),
)
// LocalDocEditor (row templates, the offline recovery preview): the same nodes with BlockNote's plain
// image, so the viewer's button appears only in page bodies (docs/adr/2386-*).
const localSchema = BlockNoteSchema.create(editorSchemaSpecs({ pageEmbed: pageEmbedSpec, codeBlock: mermaidCodeBlockSpec }))

type CollabEditorProps = {
  pageId: string
  wsId: string
  me: UserDTO
  /** page title, kept with the device copy and its recovery items */
  title?: string
  onCollabChange?: (state: CollabState) => void
  onEditorReady?: (editor: InklingEditor | null) => void
  /** Ink mode or an edit lock — the body is not editable */
  readOnly?: boolean
  /** Pen mode is on: no PDF previews in the body (docs/adr/2481-*) */
  penMode?: boolean
  /** false: no "Comment" in the block menu and the text toolbar (a page beside another has no comment panel) */
  comments?: boolean
}

/**
 * The page editor. When the sync gate (lib/offline/gate.ts) does not let the device copy merge, the
 * session is thrown away and a new one opens from the server (`epoch`), with a notice saying why.
 */
export function CollabEditor(props: CollabEditorProps) {
  // the paste handler reads the server's turned-off features outside React (featureOffNow)
  useDisabledFeatures()
  const { epoch, notice, onReopen } = useReopen()
  return (
    <>
      {notice}
      <CollabEditorSession key={epoch} {...props} onReopen={onReopen} />
    </>
  )
}

function CollabEditorSession({
  pageId,
  wsId,
  me,
  title,
  onCollabChange,
  onEditorReady,
  readOnly = false,
  penMode = false,
  comments = true,
  onReopen,
}: CollabEditorProps & { onReopen: (why: BlockedReason | null) => void }) {
  const t = useT()

  // The page needs a newer document schema than this build knows (docs/adr/2425-*): read-only + banner.
  const [schemaNeeds, setSchemaNeeds] = useState<number | null>(null)
  const { doc, provider, copy, hadCopy, loaded, status, synced, users, scope } = useCollabDoc({ pageId, wsId, userId: me.id, title, onReopen, onSchema: setSchemaNeeds })

  // Report collab state to the parent (PageView) — for the top-bar connection dot / online users
  useEffect(() => {
    onCollabChange?.({ status, synced, users, scope, ...(schemaNeeds !== null ? { schemaNeeds } : {}) })
  }, [status, synced, users, scope, schemaNeeds, onCollabChange])

  // No server and nothing on this device for this page: say so instead of an empty editor whose
  // typing would only start a second, unrelated history (docs/adr/2202-*).
  const offline = useOfflineStatus()
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (synced) return
    const timer = window.setTimeout(() => setLate(true), 4000)
    return () => window.clearTimeout(timer)
  }, [synced])
  const unreachable = !synced && (offline.offline || (late && status !== 'connected'))
  if (copy !== undefined && nothingToShow({ hadCopy, loaded, unreachable })) {
    return (
      <div data-testid="offline-not-cached" className="rounded-md border border-line px-4 py-6 text-center text-sm text-sub">
        {t(offline.enabled ? 'offline.notCached' : 'offline.notCachedOff')}
      </div>
    )
  }

  // The "Connecting…" pill fades in only when the connection takes longer than 400 ms (`nd-late`),
  // so a normal page open does not flash it for one frame (docs/adr/1222-*).
  if (!provider) {
    return (
      <div className="relative">
        <div className="nd-late pointer-events-none absolute -top-1 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line bg-app px-3 py-1 text-xs text-sub shadow-sm">
          {t('editor.connecting')}
        </div>
      </div>
    )
  }
  return (
    <>
      {schemaNeeds !== null && (
        <div role="status" data-testid="schema-readonly" className="mb-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-ink">
          <span className="min-w-0 flex-1">{t('docSchema.readOnly')}</span>
          <button type="button" onClick={() => window.location.reload()} className="shrink-0 text-xs font-medium text-ink underline-offset-2 hover:underline">
            {t('docSchema.reload')}
          </button>
        </div>
      )}
    <CollabEditorBody
      pageId={pageId}
      wsId={wsId}
      me={me}
      doc={doc}
      provider={provider}
      synced={synced}
      deviceCopy={hadCopy}
      onEditorReady={onEditorReady}
      readOnly={readOnly || schemaNeeds !== null}
      penMode={penMode}
      comments={comments}
    />
    </>
  )
}

function CollabEditorBody({
  pageId,
  wsId,
  me,
  doc,
  provider,
  synced,
  deviceCopy,
  onEditorReady,
  readOnly,
  penMode,
  comments,
}: {
  pageId: string
  wsId: string
  me: UserDTO
  doc: Y.Doc
  provider: HocuspocusProvider
  synced: boolean
  /** the body came from this device's offline copy (shown until the server answers) */
  deviceCopy: boolean
  onEditorReady?: (editor: InklingEditor | null) => void
  readOnly: boolean
  penMode: boolean
  comments: boolean
}) {
  const { resolved } = useTheme()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const t = useT()

  const editor = useCreateBlockNote(
    {
      schema,
      collaboration: {
        fragment: doc.getXmlFragment('document'),
        // `id` rides along in the awareness state so presence can show the member's status (docs/adr/1846-*)
        user: awarenessUser(me),
        provider: { awareness: provider.awareness ?? undefined },
        showCursorLabels: 'activity',
      },
      // BlockNote's own UI strings follow the app locale. The app remounts on a language change,
      // so choosing the dictionary once at editor creation is enough.
      dictionary: editorDictionary(),
      uploadFile: (file: File) => {
        noticeSecretFile(file.name, queryClient, wsId, pageId)
        return uploadFile(wsId, file, pageId)
      },
      // A bare URL pasted on an empty line becomes an embed/card block (switchable to a link).
      // Pasted Markdown keeps math and callouts, pasted KaTeX its TeX, as Inkling blocks (lib/paste/).
      // Pasted keys or .env text offer to hide the page from AI (docs/adr/2767-*); the paste goes on.
      pasteHandler: ({ event, editor, defaultPasteHandler }) =>
        noticeSecretPaste(event, queryClient, wsId, pageId) ||
        pastePicturesInCell(event, editor as InklingEditor) ||
        handleUrlPaste(event, editor as InklingEditor) ||
        pasteFlatInColumn(event, editor) ||
        withInklingPaste(editor, () => defaultPasteHandler(pasteOptions(event.clipboardData?.getData('text/plain') ?? ''))),
      // Link clicks: BlockNote's default opens every link with window.open — internal links move in
      // the app instead (lib/internalLinks.ts, onClickCapture below).
      links: { onClick: editorLinkClick },
      // The header row / column switches in the block menu and the table handles (docs/adr/2784-*).
      tables: { headers: true },
      // The registry's editor keys (⌘L, ⌘Enter, ⌘D, ⌘⇧D, ⌘., ⌘⇧E — docs/adr/1400-*), the typed
      // pipe row that becomes a table on Enter (docs/adr/1642-*) and select pickers in blocks
      // that ProseMirror must not take as clicks on the block (lib/selectPickerGuard.ts), and Enter into
      // the table of a selected database block (lib/databaseKeys.ts)
      extensions: [inklingShortcuts(), tableQuickInput(), tableSelectAll(), selectPickerGuard(), columnsExtension(), databaseEntry(), cellImages()],
    },
    [provider],
  )
  // The command palette runs editor commands (headings, move, duplicate, …) on this body.
  useEditorPaletteCommands(editor, readOnly)

  // Cap the Yjs undo history (docs/adr/0701-*): y-prosemirror's UndoManager keeps every
  // capture forever (and keeps deleted structs from GC) — long typing sessions grow without bound.
  useEffect(() => capUndoHistory(editor), [editor])

  // For a never-edited document (empty fragment), materialize the initial paragraph in the real
  // Yjs doc. In collaboration mode BlockNote creates the initial paragraph only on the PM side
  // (id: "initialBlockId" placeholder), so the empty paragraph on screen is a ghost missing from
  // Yjs, and the side menu's + button has no real block to target until the first keystroke.
  useEffect(() => {
    // A read-only (locked) connection cannot write; the server would drop the seed anyway.
    if (!synced || readOnly) return
    try {
      const frag = doc.getXmlFragment('document')
      if (frag.length === 0 && editor.isEmpty && editor.document.length > 0) {
        editor.replaceBlocks(editor.document, [{ type: 'paragraph' }])
      }
    } catch {
      // seeding failure is not fatal — the first keystroke creates the block anyway
    }
  }, [synced, readOnly, doc, editor])

  // Block anchor (?block=<id>) — opening a task from the calendar/deadlines scrolls to that block
  // and flashes it. Retries briefly until rendering catches up after sync, then removes the param.
  const [searchParams, setSearchParams] = useSearchParams()
  const anchorBlock = searchParams.get('block')
  useEffect(() => {
    if (!synced || !anchorBlock) return
    let tries = 0
    let timer = 0
    const tick = () => {
      // a block inside a folded section is hidden: open that fold first (docs/adr/1221-*)
      revealBlock(anchorBlock)
      const find = () =>
        document.querySelector(`.bn-block-outer[data-id="${CSS.escape(anchorBlock)}"], [data-id="${CSS.escape(anchorBlock)}"]`)
      const el = find()
      if (el) {
        // instant, then held in place while content above still renders (lib/pinAnchor.ts):
        // a smooth scroll aims at a position that moves while it runs
        // (it ends by itself or on user input, not when the param is removed below)
        el.scrollIntoView({ block: 'center' })
        pinAnchor(find)
        el.classList.add('nd-block-flash')
        window.setTimeout(() => el.classList.remove('nd-block-flash'), 1600)
      }
      if (el || ++tries > 20) {
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev)
            next.delete('block')
            return next
          },
          { replace: true },
        )
        return
      }
      timer = window.setTimeout(tick, 100)
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [synced, anchorBlock, setSearchParams])

  // Section link `#h=…` (docs/adr/2102-*): find the heading, then jump through ?block= above.
  useSectionLinkJump(pageId, synced, () => editor.document)

  // Template caret (?cursor=<blockId>:<offset>, docs/adr/0922-*): a page just created from a
  // template with {{cursor}} opens with the caret where the marker was. Retried briefly until the
  // block is in the editor after sync, then the param is removed.
  const cursorParam = searchParams.get('cursor')
  useEffect(() => {
    if (!synced || !cursorParam || readOnly) return
    const sep = cursorParam.lastIndexOf(':')
    const blockId = sep > 0 ? cursorParam.slice(0, sep) : cursorParam
    const offset = sep > 0 ? Math.max(0, Number(cursorParam.slice(sep + 1)) || 0) : 0
    let tries = 0
    let timer = 0
    const done = () =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.delete('cursor')
          return next
        },
        { replace: true },
      )
    const tick = () => {
      const block = editor.getBlock(blockId)
      if (block) {
        try {
          editor.setTextCursorPosition(block, 'start')
          if (offset > 0) {
            const tiptap = (editor as unknown as {
              _tiptapEditor?: { state: { selection: { from: number } }; commands: { setTextSelection: (p: number) => boolean } }
            })._tiptapEditor
            if (tiptap) tiptap.commands.setTextSelection(tiptap.state.selection.from + offset)
          }
          editor.focus()
        } catch {
          // a block without inline content (table, image) — leave the caret where it is
        }
        done()
        return
      }
      if (++tries > 20) {
        done()
        return
      }
      timer = window.setTimeout(tick, 100)
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [synced, cursorParam, readOnly, editor, setSearchParams])

  // Share the editor instance with the parent (PageView) — for the right panel (outline/outgoing
  // links/tags). Reset to null on unmount (document switch, folder navigation) to avoid stale state.
  useEffect(() => {
    onEditorReady?.(editor)
    return () => onEditorReady?.(null)
  }, [editor, onEditorReady])

  // A plain click on an internal link (/w/...) moves in the app; ⌘/Ctrl/Shift-click and the middle
  // button open a new tab (lib/internalLinks.ts).
  const onClickCapture = (e: React.MouseEvent) => {
    internalLinkClick(e, navigate)
  }
  // Image viewer (docs/adr/2386-*): a click on an editable image selects the block, so a double-click
  // opens it there; a read-only body (lock, read-only link) opens it with one click. The corner
  // button (zoomableImage.ts) opens it in both. A picture in a table cell (docs/adr/2953-*) has no
  // selection or button of its own: one click opens it everywhere.
  const onImageOpen = (e: React.MouseEvent<HTMLDivElement>) => {
    const img = imageTarget(e.target)
    if (!img || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const inCell = img.matches(CELL_IMAGE_SELECTOR)
    if ((e.type === 'click') !== (readOnly || inCell)) return
    e.preventDefault()
    if (inCell && !readOnly) caretBehindPicture(editor, img)
    openFromImage(e.currentTarget, img)
  }

  return (
    <div
      className="relative"
      onClickCapture={onClickCapture}
      onAuxClick={editableLinkAuxClick}
      onClick={onImageOpen}
      onDoubleClick={onImageOpen}
    >
      {!synced && (
        <div
          data-testid={deviceCopy ? 'offline-device-copy' : undefined}
          className="nd-late pointer-events-none absolute -top-1 left-1/2 z-10 -translate-x-1/2 rounded-full border border-line bg-app px-3 py-1 text-xs text-sub shadow-sm"
        >
          {t(deviceCopy ? 'offline.deviceCopy' : 'editor.connecting')}
        </div>
      )}
      {/* databases in the body are edited by whoever may edit them, also on a page locked for them */}
      <LiveDatabasesContext.Provider value={!penMode}>
      {/* slashMenu, sideMenu and formattingToolbar are the app's own versions below; BlockNote's are off so
          that no controller runs twice. The rest of its UI (link toolbar, table handles, …) stays. */}
      <BlockNoteView
        editor={editor}
        theme={resolved}
        slashMenu={false}
        sideMenu={false}
        formattingToolbar={false}
        editable={!readOnly}
      >
        <SlashMenu editor={editor} />
        {/* the app's block menu and text toolbar; only a page body takes comments */}
        <EditorComments.Provider value={comments}>
          <BlockSideMenu />
          <FormatBar />
        </EditorComments.Provider>
        <WikilinkMenu editor={editor} wsId={wsId} />
        <MentionMenu editor={editor} wsId={wsId} />
        <QueryBlockPortals editor={editor} wsId={wsId} />
        <MermaidPortals editor={editor} />
        <PdfPortals editor={editor} readOnly={readOnly} pageId={pageId} penMode={penMode} />
      </BlockNoteView>
      </LiveDatabasesContext.Provider>
    </div>
  )
}

/**
 * The page editor over a local Y.Doc with no server connection: row templates
 * (docs/adr/1182-*). Same schema, menus, uploads and paste handling as a page, so whatever the
 * editor can write survives (callouts, mentions, embeds). The caller loads the document and saves
 * its updates; there is no presence or live sync.
 */
export function LocalDocEditor({
  doc,
  wsId,
  uploadPageId,
  me,
  readOnly = false,
  placeholder,
}: {
  doc: Y.Doc
  wsId: string
  /** Uploads are attached to this page (the collection), so they follow its visibility. */
  uploadPageId: string
  me: UserDTO
  readOnly?: boolean
  placeholder?: string
}) {
  const { resolved } = useTheme()
  const navigate = useNavigate()
  const editor = useCreateBlockNote(
    {
      schema: localSchema,
      collaboration: {
        fragment: doc.getXmlFragment('document'),
        user: { name: me.name, color: userColor(me.id) },
        provider: { awareness: undefined },
        showCursorLabels: 'activity',
      },
      dictionary: editorDictionary(),
      ...(placeholder ? { placeholders: { emptyDocument: placeholder } } : {}),
      uploadFile: (file: File) => uploadFile(wsId, file, uploadPageId),
      pasteHandler: ({ event, editor, defaultPasteHandler }) =>
        pastePicturesInCell(event, editor as InklingEditor) ||
        handleUrlPaste(event, editor as InklingEditor) ||
        pasteFlatInColumn(event, editor) ||
        withInklingPaste(editor, () => defaultPasteHandler(pasteOptions(event.clipboardData?.getData('text/plain') ?? ''))),
      links: { onClick: editorLinkClick },
      // The header row / column switches in the block menu and the table handles (docs/adr/2784-*).
      tables: { headers: true },
      extensions: [inklingShortcuts(), tableQuickInput(), tableSelectAll(), selectPickerGuard(), columnsExtension(), cellImages()],
    },
    [doc],
  )
  useEffect(() => capUndoHistory(editor), [editor])
  // Same seeding as CollabEditorBody: an empty fragment gets a real first paragraph.
  useEffect(() => {
    if (readOnly) return
    try {
      const frag = doc.getXmlFragment('document')
      if (frag.length === 0 && editor.isEmpty && editor.document.length > 0) {
        editor.replaceBlocks(editor.document, [{ type: 'paragraph' }])
      }
    } catch {
      // not fatal: the first keystroke creates the block
    }
  }, [readOnly, doc, editor])
  const onClickCapture = (e: React.MouseEvent) => {
    internalLinkClick(e, navigate)
  }
  return (
    <div className="relative" onClickCapture={onClickCapture} onAuxClick={editableLinkAuxClick}>
      <BlockNoteView editor={editor} theme={resolved} slashMenu={false} sideMenu={false} formattingToolbar={false} editable={!readOnly}>
        <SlashMenu editor={editor} />
        <BlockSideMenu />
        <FormatBar />
        <WikilinkMenu editor={editor} wsId={wsId} />
        <MentionMenu editor={editor} wsId={wsId} />
        <QueryBlockPortals editor={editor} wsId={wsId} />
        <MermaidPortals editor={editor} />
      </BlockNoteView>
    </div>
  )
}
