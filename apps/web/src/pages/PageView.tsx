import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import './pageView.css'
import { createPortal } from 'react-dom'
import { useParams, useSearchParams } from 'react-router'
import { useDroppable } from '@dnd-kit/core'
import { useQueryClient } from '@tanstack/react-query'
import type { PageAccessLevel, PageLockDTO, PageMetaDTO } from '@inkling/shared'
import {
  qkAdmin,
  recordPageView,
  useBookmarks,
  useMe,
  useMembers,
  usePageLock,
  useAskForMissingPage,
  usePages,
  useShareStatus,
  useToggleBookmark,
  useUpdatePage,
} from '../api'
import { useUnsavedAtRisk, useUnsavedEdits } from '../lib/collabSocket'
import { setActiveEditor } from '../lib/activeEditor'
import { registerPageEditor } from '../lib/activeEditor'
import { closeRowPeek, useRowPeek } from '../lib/rowPeek'
import { LINE_WIDTH_FULL, setLastPage, usePrefs } from '../lib/prefs'
import { appendFilesToEditor, useFileDropZone } from '../lib/fileDrop'
import { InkLayer } from '../components/ink/InkLayer'
import { KindIcon } from '../components/PageIconGlyph'
import { ariaKeys } from '../components/MenuShortcut'
import { shortcutLabel, useCommand, useShortcutKeys, withShortcut } from '../lib/shortcuts'
import { EDITOR_DROP_ID } from '../components/dnd/AppDnd'
import { useLayout } from '../components/AppLayout'
import { Breadcrumb } from '../components/Breadcrumb'
import { EmojiPicker } from '../components/EmojiPicker'
import { PageCover } from '../components/PageCover'
import {
  CollabEditor,
  type CollabState,
  type ConnStatus,
  type InklingEditor,
} from '../components/CollabEditor'
import { FolderView } from '../components/FolderView'
import { RightPanel } from '../components/RightPanel'
import { RowPageHistory } from '../components/collection/RowPageHistory'
import { RowClaimButton } from '../components/collection/RowMarks'
import { RowProperties } from '../components/collection/RowProperties'
import { ShareModal } from '../components/ShareModal'
import { SidebarButton } from '../components/SidebarButton'
import { PageLockModal } from '../components/PageLockModal'
import { SuspiciousNotice } from '../components/SuspiciousNotice'
import { LargePageNotice } from '../components/LargePageNotice'
import { SuggestionsNotice } from '../components/SuggestionsPanel'
import { SectionMarkers } from '../components/SectionMarkers'
import { AgentView } from '../components/AgentView'
import { SplitPageModal } from '../components/SplitPageModal'
import { PageFollowPanel } from '../components/PageFollow'
import { usePageSubscription } from '../notificationsApi'
import { useIsPhone, useMediaQuery } from '../lib/useMediaQuery'
import { PageHeaderMenu } from '../components/PageHeaderMenu'
import { PageProvenanceBadge } from '../components/PageProvenanceBadge'
import { Modal } from '../components/Modal'
import { agentRuleLine, editableByLine, lockRootOf, readOnlyByLock } from '../lib/editLock'
import { askPageHead, onPageHeadAsk, PEN_COLUMN, PEN_LEAD, PEN_ROW, PEN_SCROLL, READ_COLUMN } from '../lib/pageHead'
import { useIsGuest } from '../lib/useGuest'
import { levelLabel } from '../lib/pageAccess'
import { NoteParts } from '../components/NoteParts'
import { CommentBadges } from '../components/comments/CommentBadges'
import { goToBlock, sayBlockGone } from '../components/comments/goToBlock'
import { OnlineUsers } from '../components/OnlineUsers'
import { Spinner } from '../components/Spinner'
import { NavButtons } from '../components/NavButtons'
import { WordCount } from '../components/WordCount'
import { MiniToc } from '../components/MiniToc'
import { HeadingFolds } from '../components/HeadingFolds'
import { revealBlock } from '../lib/headingFolds'
import { OPEN_PANEL_EVENT, requestPanelSection } from '../lib/panelSections'
import { LinkPreview } from '../components/LinkPreview'
import { useMarginDrag } from '../lib/marginDrag'
import { printElement } from '../lib/printPage'
import { LaterModal } from '../components/LaterPanel'
import { VerifiedIcon, VerifiedListModal, VerifyBadge, VerifyModal } from '../components/PageVerify'
import { PresentIcon, Presentation } from '../components/Presentation'
import { cloneForSlides, topLevelBlocks } from '../lib/present'
import { statusByUser } from '../memberStatusApi'
import {
  BellIcon,
  ClockIcon,
  GlobeIcon,
  HistoryIcon,
  ImageIcon,
  LinkIcon,
  LockIcon,
  PanelRightIcon,
  PenIcon,
  SplitIcon,
  StarIcon,
  TextSearchIcon,
  UserIcon,
  XIcon,
} from '../components/Icons'
import { reloadOnceForStaleChunk } from '../lib/pwa'
import { instructionLengthOf } from '../lib/instructionLength'
import { useInstructionLengths } from '../lib/instructionLengthApi'
import { InstructionLengthWarning } from '../components/InstructionLengthWarning'
import { t as tr, useT, type TKey } from '../i18n'
import { LimitNote } from '../components/LimitNote'
import { holdsLimited } from '../lib/pageLimit'


// Database views and the canvas (React Flow + d3) are separate chunks: a plain doc page never
// downloads them (docs/adr/0704-route-and-feature-code-splitting.md).
const CollectionView = lazy(() =>
  import('../components/collection/CollectionView').then((m) => ({ default: m.CollectionView }), reloadOnceForStaleChunk),
)
// a row opened from a database inside this page (docs/adr/2832-*)
const RowPeek = lazy(() =>
  import('../components/collection/RowPeek').then((m) => ({ default: m.RowPeek }), reloadOnceForStaleChunk),
)
const CanvasView = lazy(() =>
  import('../components/canvas/CanvasView').then((m) => ({ default: m.CanvasView }), reloadOnceForStaleChunk),
)
const viewFallback = (
  <div className="flex justify-center py-10">
    <Spinner size={22} />
  </div>
)

// Labels are dictionary keys, translated at render.
const STATUS_STYLE: Record<ConnStatus, { dot: string; label: TKey }> = {
  connected: { dot: 'bg-green-500', label: 'page.statusConnected' },
  connecting: { dot: 'bg-yellow-500', label: 'page.statusConnecting' },
  disconnected: { dot: 'bg-red-500', label: 'page.statusDisconnected' },
}

function StatusDot({ status }: { status: ConnStatus }) {
  const t = useT()
  // Local edits the server has not acknowledged for a while, on this page or one just left
  // (docs/adr/1926-*): said in words, not only by the dot's colour.
  const unsaved = useUnsavedEdits()
  // On this device's offline copy the edits survive a reload: "not uploaded yet" instead of
  // "not saved yet" (docs/adr/2204-*).
  const atRisk = useUnsavedAtRisk()
  // Connected is the normal state and says nothing. Every page connects for a moment when it opens, and a
  // short drop heals by itself: only what lasts is said.
  const off = status !== 'connected'
  const [showOff, setShowOff] = useState(false)
  useEffect(() => {
    if (!off) {
      setShowOff(false)
      return
    }
    const id = window.setTimeout(() => setShowOff(true), 1500)
    return () => window.clearTimeout(id)
  }, [off])
  if (unsaved) {
    const label = atRisk ? t('page.statusUnsaved') : t('offline.statusUnsent')
    const hint = `${label} · ${t(STATUS_STYLE[status].label)}. ${atRisk ? t('page.statusUnsavedHint') : t('offline.statusUnsentHint')}`
    return (
      <span role="status" data-testid="page-unsent" data-at-risk={atRisk ? '1' : '0'} title={hint} aria-label={hint} className="inline-flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
        <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />
        <span className="whitespace-nowrap">{label}</span>
      </span>
    )
  }
  if (!showOff) return null
  const s = STATUS_STYLE[status]
  return (
    <span role="status" data-testid="page-connection" className="inline-flex items-center gap-1.5 text-xs text-sub">
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${s.dot}`} aria-hidden />
      <span className="whitespace-nowrap">{t(s.label)}</span>
    </span>
  )
}

// The title input is fully remounted per page via key={page.id}, so no state lingers.
function TitleInput({
  page,
  onCommit,
  onEnter,
  readOnly = false,
  compact = false,
}: {
  page: PageMetaDTO
  onCommit: (title: string) => void
  onEnter: () => void
  /** Edit lock: the title is shown but cannot be changed */
  readOnly?: boolean
  /** Canvas: one line above the drawing area */
  compact?: boolean
}) {
  const [title, setTitle] = useState(page.title)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    document.title = `${title || tr('common.untitled')} · Inkling`
  }, [title])

  // Leaving within the half second (Esc right after typing a new row's name) saves instead of dropping it.
  const pending = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current)
      pending.current?.()
    },
    [],
  )

  const onChange = (value: string) => {
    setTitle(value)
    window.clearTimeout(timerRef.current)
    pending.current = () => {
      pending.current = null
      onCommit(value)
    }
    timerRef.current = window.setTimeout(() => pending.current?.(), 500)
  }

  // Long titles used to be clipped in a single-line input → wrapping textarea. Height is refitted whenever content/width changes.
  // (Width changes: rotation, sidebar toggle, opening the panel → ResizeObserver)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const fit = useCallback(() => {
    const el = areaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [])
  useLayoutEffect(fit, [title, fit])
  useEffect(() => {
    const el = areaRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let w = el.clientWidth
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === w) return
      w = el.clientWidth
      fit()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fit])

  return (
    <textarea
      ref={areaRef}
      rows={1}
      value={title}
      readOnly={readOnly}
      aria-readonly={readOnly || undefined}
      // The title is a single-line value — pasted newlines become spaces.
      onChange={(e) => onChange(e.target.value.replace(/\r?\n/g, ' '))}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          onEnter()
        }
      }}
      placeholder={tr('common.untitled')}
      data-page-title
      className={`block w-full resize-none overflow-hidden border-none bg-transparent font-bold leading-tight text-ink placeholder:text-sub/70 focus-visible:outline-none ${
        compact ? 'text-2xl' : 'mb-2 text-[1.75rem] sm:text-4xl sm:leading-tight'
      }`}
    />
  )
}

// Cover + emoji icon + title, together. Each kind branch renders this instead of TitleInput.
// The outer wrapper remounts via key={page.id}, so state here (the emoji popover) resets too.
export function PageHeading({
  wsId,
  page,
  onCommit,
  onEnter,
  readOnly = false,
  banner,
  compact = false,
  pen = false,
}: {
  wsId: string
  page: PageMetaDTO
  onCommit: (title: string) => void
  onEnter: () => void
  /** Edit lock: cover, icon and title are shown without editing affordances */
  readOnly?: boolean
  /** Lock banner, shown above the title */
  banner?: ReactNode
  /** Canvas: icon and title on one line, "Add cover / icon" over its right end instead of rows above it */
  compact?: boolean
  /** The pen is on: the title stands where the stored strokes expect it (lib/pageHead.ts) */
  pen?: boolean
}) {
  const updatePage = useUpdatePage(wsId)
  const [emojiOpen, setEmojiOpen] = useState(false)
  const iconBtnRef = useRef<HTMLButtonElement>(null)
  // The emoji picker opens at the icon's button; where that one is not shown (a touch screen), at the title.
  const titleRef = useRef<HTMLDivElement>(null)
  useEffect(() => (readOnly ? undefined : onPageHeadAsk((what) => what === 'icon' && setEmojiOpen(true))), [readOnly])

  const cover = <PageCover wsId={wsId} page={page} readOnly={readOnly} />
  const icon = page.icon ? (
    <button
      ref={iconBtnRef}
      type="button"
      onClick={() => setEmojiOpen((v) => !v)}
      disabled={readOnly}
      aria-label={tr('page.changeIcon')}
      title={readOnly ? undefined : tr('page.changeIcon')}
      className={`-ml-1.5 flex shrink-0 items-center justify-center rounded-lg leading-none transition-colors duration-150 hover:bg-hover disabled:hover:bg-transparent ${
        compact ? 'h-9 w-9 text-2xl' : 'mb-1 h-12 w-12 text-4xl'
      }`}
    >
      {page.icon}
    </button>
  ) : readOnly ? null : (
    // No icon chosen: no big default emoji above the title — a quiet "Add icon" that shows on
    // hover / tap in the page (like "Add cover"); the sidebar tree's icon button works too.
    <button
      ref={iconBtnRef}
      type="button"
      onClick={() => setEmojiOpen((v) => !v)}
      className={`nd-head-add -ml-1.5 mb-1 flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-xs text-sub transition-opacity duration-150 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover/page:opacity-100 ${
        emojiOpen ? 'opacity-100' : 'opacity-0'
      }`}
    >
      <KindIcon kind={page.kind} size={14} />
      {tr('page.addIcon')}
    </button>
  )
  const title = <TitleInput page={page} onCommit={onCommit} onEnter={onEnter} readOnly={readOnly} compact={compact} />
  const picker = emojiOpen && !readOnly && (
    <EmojiPicker
      anchorRef={(iconBtnRef.current?.offsetParent ? iconBtnRef : titleRef) as RefObject<HTMLElement | null>}
      hasIcon={!!page.icon}
      onSelect={(icon) => updatePage.mutate({ id: page.id, input: { icon } })}
      onRemove={() => updatePage.mutate({ id: page.id, input: { icon: null } })}
      onClose={() => setEmojiOpen(false)}
    />
  )

  if (compact) {
    return (
      <>
        {page.coverUrl && cover}
        {banner}
        <div className="relative flex items-center gap-2">
          {page.icon && icon}
          <div ref={titleRef} className="min-w-0 flex-1">
            {title}
          </div>
          {!readOnly && (!page.coverUrl || !page.icon) && (
            // out of the title's way (and of taps on it) until the line is hovered or tapped
            <div
              className={`absolute right-0 top-1/2 flex -translate-y-1/2 items-center gap-2 bg-app pl-3 transition-opacity duration-150 *:mb-0 ${
                emojiOpen
                  ? ''
                  : 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/page:pointer-events-auto group-hover/page:opacity-100'
              }`}
            >
              {!page.coverUrl && cover}
              {!page.icon && icon}
            </div>
          )}
        </div>
        {picker}
      </>
    )
  }
  return (
    <>
      {pen ? (
        // the same heights as when the first strokes were written, whatever is shown while reading
        <>
          {page.coverUrl ? cover : <div className={`${PEN_ROW} ${page.icon ? '' : PEN_LEAD}`} />}
          {page.icon ? icon : page.coverUrl && <div className={PEN_ROW} />}
        </>
      ) : !page.coverUrl && !page.icon ? (
        // both still to add: one quiet line above the title, not two
        <div className="nd-head-add mb-1 flex h-6 items-center gap-3 *:mb-0">
          {!readOnly && cover}
          {icon}
        </div>
      ) : (
        <>
          {cover}
          {icon}
        </>
      )}
      {banner}
      <div ref={titleRef}>{title}</div>
      {picker}
    </>
  )
}

// Edit lock line under the page icon (docs/adr/0970-*): who can edit, the agent rule, and whether
// the viewer can edit. Clicking it opens the lock dialog (details, or management for managers).
function LockBanner({
  wsId,
  pageId,
  lock,
  readOnly,
  onOpen,
}: {
  wsId: string | undefined
  pageId: string | undefined
  lock: PageLockDTO | undefined
  readOnly: boolean
  onOpen: () => void
}) {
  const agentRule = lock ? agentRuleLine(lock) : null
  // "long" badge of an instruction page (docs/adr/2021-*): the server measures, members only
  const lengths = useInstructionLengths(wsId, !!lock?.instructions)
  const inheritedFrom = lock && lock.locked && !lock.own && lock.lockRoot ? lock.lockRoot.title : null
  return (
    <button
      type="button"
      onClick={onOpen}
      title={tr('lock.badgeTitle')}
      className="nd-head-note"
    >
      <span className="flex items-center gap-1 font-medium text-ink">
        <LockIcon size={12} />
        {tr('lock.badge')}
      </span>
      <NoteParts
        parts={[
          ...(lock ? [{ key: 'who', text: editableByLine(lock) }] : []),
          ...(agentRule ? [{ key: 'agents', text: agentRule, dot: true }] : []),
          ...(inheritedFrom !== null ? [{ key: 'from', text: tr('lock.inheritedFrom', { title: inheritedFrom || tr('common.untitled') }), dot: true }] : []),
          ...(readOnly ? [{ key: 'you', text: tr('lock.readOnlyHint'), dot: true, className: 'text-ink' }] : []),
        ]}
      />
      {lock?.instructions && <InstructionLengthWarning length={instructionLengthOf(lengths.data, pageId)} compact />}
      {lock?.canManage && <span className="text-accent">{tr('lock.manage')}</span>}
    </button>
  )
}

/** A guest's level on this page (docs/adr/1251-*), in place of the lock banner. */
function GuestAccessNote({ level }: { level: PageAccessLevel | undefined }) {
  return (
    <div
      data-testid="guest-access-note"
      className="nd-head-note gap-2"
    >
      {/* the size of the badge that stood here, 20px high and 14px wider than its word: the line breaks where it did
          (lib/pageHead.ts) */}
      <span className="flex shrink-0 items-center gap-[3px] py-0.5 text-ink">
        <UserIcon size={11} className="shrink-0" />
        {tr('access.guest')}
      </span>
      {level && <span>{tr('access.yourLevel', { level: levelLabel(level) })}</span>}
    </div>
  )
}

// Doc body wrapper — dropping a sidebar page here makes AppDnd insert a wikilink.
// useDroppable(editor-drop) is registered only while this component is mounted (= the current page is a doc),
// so canvas/folder/collection pages have no editor-drop target.
// fullWidth=true drops the container's max-w (full width) and keeps only generous side padding.
// Otherwise textWidth (the device's "line width" setting) is the width of the body text; the column
// adds the BlockNote side gutters (54px each, room for the block handles, 0 on phones) and its own
// padding, so the text itself — not the column — is that wide.
function EditorDropZone({
  fullWidth,
  textWidth,
  columnRef,
  pen,
  children,
}: {
  fullWidth: boolean
  textWidth: number
  pen: boolean
  /** The ink layer uses this element as its "paper" to measure position and scale */
  columnRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: EDITOR_DROP_ID })
  return (
    <div
      ref={(el) => {
        setNodeRef(el)
        columnRef.current = el
      }}
      style={fullWidth ? undefined : { maxWidth: `calc(${textWidth}px + 108px + 3rem)` }}
      className={`group/page nd-fade mx-auto ${pen ? `${PEN_COLUMN} ${PEN_SCROLL}` : READ_COLUMN} ${
        fullWidth ? 'max-w-none px-4 sm:px-10' : 'px-4 sm:px-6'
      } ${isOver ? 'rounded-md ring-2 ring-accent/40' : ''}`}
    >
      {children}
    </div>
  )
}

export function PageView() {
  const { wsId, pageId } = useParams()
  // tooltips and the ⋯ menu carry the keys; re-render when the user changes one
  useShortcutKeys()
  const { openSearch } = useLayout()
  const me = useMe()
  const pages = usePages(wsId ?? '')
  const updatePage = useUpdatePage(wsId ?? '')
  const bookmarks = useBookmarks(wsId ?? '')
  const toggleBookmark = useToggleBookmark(wsId ?? '')
  const prefs = usePrefs()

  const page = pages.data?.find((p) => p.id === pageId)
  const askingForPage = useAskForMissingPage(wsId ?? '', pageId, pages.data)
  // Guest of this workspace (docs/adr/1252-*): only the page itself, its comments and backlinks.
  // Sharing, locks, history, notifications, reviews, favorites and the pen are member features.
  const guest = useIsGuest(wsId)
  // One view per page open → the page's read counter (totals only, docs/adr/0953-*)
  const pageLoaded = !!page
  useEffect(() => {
    if (pageId && pageLoaded && !guest) recordPageView(pageId)
  }, [pageId, pageLoaded, guest])
  const isDoc = page?.kind === 'doc'
  const isCanvas = page?.kind === 'canvas'
  const isBookmarked = !!page && (bookmarks.data ?? []).some((b) => b.pageId === page.id)

  // M15 public sharing — doc/collection/folder can be published (lookup skipped for private pages). Drives the 🌐 indicator.
  const canShare = !guest && (page?.kind === 'doc' || page?.kind === 'collection' || page?.kind === 'folder')
  const shareStatus = useShareStatus(page?.id, !!page && canShare && page.scope !== 'private')
  const isShared = !!shareStatus.data?.shared
  const [shareOpen, setShareOpen] = useState(false)
  const [lockOpen, setLockOpen] = useState(false)
  useEffect(() => setLockOpen(false), [pageId])
  const [rowHistoryOpen, setRowHistoryOpen] = useState(false)
  useEffect(() => setRowHistoryOpen(false), [pageId])
  // Page notifications (in the ⋯ menu). `following` puts a check on the item and a dot on ⋯.
  const [followOpen, setFollowOpen] = useState(false)
  useEffect(() => setFollowOpen(false), [pageId])
  // Save for later / reminder (docs/adr/1410-*), in the ⋯ menu.
  const [laterOpen, setLaterOpen] = useState(false)
  useEffect(() => setLaterOpen(false), [pageId])
  // Verification (docs/adr/1840-*) and presentation mode (docs/adr/1843-*), in the ⋯ menu.
  const [verifyOpen, setVerifyOpen] = useState(false)
  const [verifiedListOpen, setVerifiedListOpen] = useState(false)
  const [slides, setSlides] = useState<Element[] | null>(null)
  useEffect(() => {
    setVerifyOpen(false)
    setVerifiedListOpen(false)
    setSlides(null)
  }, [pageId])
  // Members' status messages for the presence avatars (docs/adr/1846-*); guests have no members list.
  const members = useMembers(guest ? '' : (wsId ?? ''))
  const memberStatuses = statusByUser(members.data)
  // Split into subpages (docs/adr/1140-*); `?split=1` (the "large page" notification) opens it.
  const [splitOpen, setSplitOpen] = useState(false)
  // "What an agent reads" dialog (docs/adr/2389-*); the editor stays mounted under it
  const [agentViewOpen, setAgentViewOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => setSplitOpen(false), [pageId])
  useEffect(() => {
    if (searchParams.get('split') !== '1') return
    setSplitOpen(true)
    const next = new URLSearchParams(searchParams)
    next.delete('split')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])
  const pageSub = usePageSubscription(page?.id)
  const following = pageSub.data?.effective.level === 'all'
  const isPhone = useIsPhone()
  const rowPeek = useRowPeek()
  useEffect(() => closeRowPeek, [pageId])
  // a tablet or a phone: pen mode is one press away there, with a mouse it is among the page tools
  const hasPen = useMediaQuery('(any-pointer: coarse)')
  const noHover = useMediaQuery('(hover: none)')

  const [collab, setCollab] = useState<CollabState>({
    status: 'connecting',
    synced: false,
    users: [],
  })
  const [editor, setEditor] = useState<InklingEditor | null>(null)
  const [rightOpen, setRightOpen] = useState(() => {
    // On phones/narrow tablets (<768px) the panel is an overlay covering the body, so restoring the saved
    // "open" state on every page open would hide the body each time → narrow screens always start closed.
    if (window.matchMedia('(max-width: 767.98px)').matches) return false
    try {
      return localStorage.getItem('inkling:rightPanel') === '1'
    } catch {
      return false
    }
  })

  // For "Page to open on launch: last" — remembered only when an existing page was actually opened.
  useEffect(() => {
    if (wsId && page?.id) setLastPage(wsId, page.id)
  }, [wsId, page?.id])

  // A request for a section of the right panel (⌘;, a comment badge, `?thread=`) → open the panel. RightPanel opens the section.
  useEffect(() => {
    const onRequest = () => {
      setRightOpen(true)
      try {
        localStorage.setItem('inkling:rightPanel', '1')
      } catch {
        // ignore
      }
    }
    window.addEventListener(OPEN_PANEL_EVENT, onRequest)
    return () => window.removeEventListener(OPEN_PANEL_EVENT, onRequest)
  }, [])

  const toggleRight = () => {
    setRightOpen((v) => {
      const next = !v
      try {
        localStorage.setItem('inkling:rightPanel', next ? '1' : '0')
      } catch {
        // ignore
      }
      return next
    })
  }


  const bodyRef = useRef<HTMLDivElement>(null)
  // Pen mode — when on, the body is locked and a pen layer sits on top (same idea as PDF annotation).
  const inkColumnRef = useRef<HTMLDivElement>(null)
  // Pen mode belongs to the page it was turned on for (docs/adr/1340-*): on a page change it is off
  // in the very first render of the new page, so no ink layer mounts for it in passing.
  const [penPageId, setPenPageId] = useState<string | null>(null)
  const penMode = !!pageId && penPageId === pageId
  // The pen gives the title its old room back (lib/pageHead.ts): what is being read stays where it is on the screen.
  const titleAt = useRef<number | null>(null)
  const titleTop = () => bodyRef.current?.querySelector('[data-page-title]')?.getBoundingClientRect().top ?? null
  const setPen = (next: string | null) => {
    titleAt.current = titleTop()
    setPenPageId(next)
  }
  useLayoutEffect(() => {
    const was = titleAt.current
    titleAt.current = null
    const now = titleTop()
    if (was !== null && now !== null && bodyRef.current) bodyRef.current.scrollTop += now - was
  }, [penMode])
  // Turn pen mode off when switching pages — prevents accidental strokes on another page.
  useEffect(() => setPenPageId(null), [pageId])
  // Narrow screens: navigating to another page from the panel (backlinks etc.) closes the overlay panel to show the new body.
  useEffect(() => {
    if (window.matchMedia('(max-width: 767.98px)').matches) setRightOpen(false)
  }, [pageId])

  // Is the title on the screen? (the bar of a phone says it only when it is not)
  const [titleInSight, setTitleInSight] = useState(true)
  const shownPage = page?.id
  useEffect(() => {
    const root = bodyRef.current
    const title = root?.querySelector('[data-page-title], h1')
    if (!isPhone || !root || !title) {
      setTitleInSight(false)
      return
    }
    setTitleInSight(true)
    const io = new IntersectionObserver(([e]) => setTitleInSight(e.isIntersecting), { root })
    io.observe(title)
    return () => io.disconnect()
  }, [isPhone, shownPage])

  const handleCollab = useCallback((s: CollabState) => setCollab(s), [])

  // Edit lock (docs/adr/0970-*). The page list marks only pages with their own lock, so the
  // effective lock comes from the nearest locked ancestor-or-self. The lock query (canEdit) is the
  // authoritative UI answer; the collab scope the server granted is the fast path (it arrives
  // before the body syncs). A read-only connection's edits are dropped by the server, so either
  // one makes the editor read-only.
  const queryClient = useQueryClient()
  const treeLockRoot = lockRootOf(pages.data, page?.id)
  // read-only because the page needs a newer app (docs/adr/2425-*): CollabEditor says so itself, so
  // it is not shown as a lock
  const schemaReadOnly = isDoc && collab.schemaNeeds !== undefined
  const scopeReadOnly = isDoc && !schemaReadOnly && collab.scope !== undefined && collab.scope !== 'read-write'
  // the database this page is a row of; a guest has no change history (docs/adr/2822-*)
  const rowOf = !guest && page?.parentId && pages.data?.find((p) => p.id === page.parentId)?.kind === 'collection' ? page.parentId : null
  const canLock = !!page && page.scope !== 'private' && !guest
  // A guest's level comes only from the lock answer (level / canEdit), so it is always asked.
  const lockEnabled = guest ? !!page : canLock && (!!treeLockRoot || scopeReadOnly)
  const lockQuery = usePageLock(page?.id, lockEnabled)
  const lockData = lockEnabled ? lockQuery.data : undefined
  const lockReadOnly =
    schemaReadOnly ||
    readOnlyByLock({ lock: lockData, asked: lockQuery.isLoading, underLock: guest || !!treeLockRoot, scope: isDoc ? collab.scope : undefined })
  const isLocked = !!lockData?.locked || !!treeLockRoot || scopeReadOnly
  // A lock appeared/disappeared in the tree or the server changed this connection's scope:
  // refresh the lock (canEdit) right away instead of waiting for it to go stale.
  const treeLockRootId = treeLockRoot?.id
  useEffect(() => {
    if (page?.id) queryClient.invalidateQueries({ queryKey: qkAdmin.pageLock(page.id) })
  }, [queryClient, page?.id, treeLockRootId, collab.scope])
  // Ink strokes are page writes too: no pen on a page the viewer cannot edit.
  useEffect(() => {
    if (lockReadOnly) setPenPageId(null)
  }, [lockReadOnly])
  // Page commands of the shortcut registry (docs/adr/1400-*, 1401-*): ⌘⌥\\ panel, ⌘⌥S favorite,
  // ⌘⌥P pen mode. The same conditions as the buttons and menu items that do the same thing.
  const canPen = isDoc && !lockReadOnly && !guest
  const togglePen = () => setPen(penMode ? null : (pageId ?? null))
  const penItem = {
    id: 'pen',
    label: tr('page.penMode'),
    icon: <PenIcon size={16} />,
    checked: penMode,
    shortcut: 'page.togglePen',
    onSelect: togglePen,
  }
  useCommand('page.toggleRightPanel', toggleRight, () => !!page)
  useCommand('page.toggleFavorite', () => page && toggleBookmark.mutate(page), () => !!page && !guest)
  useCommand('page.togglePen', togglePen, () => canPen)
  // the ⋯ menu's "Save for later" (docs/adr/1410-*)
  useCommand('page.saveForLater', () => setLaterOpen(true), () => !!page && !guest)
  // the tools behind the ⋯ menu's "More": found by name in the palette, offered on the same pages
  const canSplit = isDoc && !lockReadOnly && !guest
  const canPresent = isDoc && !!editor
  const canAgentView = isDoc && !guest
  const canVerify = !!page && !guest && page.kind !== 'folder'
  const canPrint = !!page && page.kind !== 'canvas' && page.kind !== 'folder'
  // read-only slides from the editor's blocks (docs/adr/1843-*)
  const present = () => {
    if (editor?.domElement) setSlides(cloneForSlides(topLevelBlocks(editor.domElement)))
  }
  const print = () => printElement(bodyRef.current, page?.title)
  useCommand('page.split', () => setSplitOpen(true), () => canSplit)
  useCommand('page.present', present, () => canPresent)
  useCommand('page.agentView', () => setAgentViewOpen(true), () => canAgentView)
  useCommand('page.history', () => requestPanelSection('history'), () => isDoc && !guest)
  useCommand('page.verify', () => setVerifyOpen(true), () => canVerify)
  useCommand('page.exportPdf', print, () => canPrint)
  const lockBanner = guest ? (
    <GuestAccessNote level={lockData?.level} />
  ) : isLocked || page?.limited || holdsLimited(pages.data, page) ? (
    <>
      {page && <LimitNote page={page} pages={pages.data} onOpen={() => setShareOpen(true)} />}
      {isLocked && <LockBanner wsId={wsId} pageId={pageId} lock={lockData} readOnly={lockReadOnly} onOpen={() => setLockOpen(true)} />}
    </>
  ) : null
  const handleEditorReady = useCallback((e: InklingEditor | null) => setEditor(e), [])

  // OS file drop — accepts the whole body (title, cover margin and empty space below the text included).
  // Files dropped onto text are caught by BlockNote first and inserted in place, so they never reach here;
  // only files dropped outside it are appended to the end of the document. The cover band is intercepted by PageCover.
  const onDropFiles = useCallback(
    (files: File[]) => {
      if (!editor || !wsId || !pageId) return
      void appendFilesToEditor(editor, wsId, pageId, files)
    },
    [editor, wsId, pageId],
  )
  const dropActive = useFileDropZone(bodyRef, onDropFiles, isDoc && !!editor && !lockReadOnly)
  // Dragging from the blank under or beside the text selects text
  useMarginDrag(bodyRef, editor, isDoc && !lockReadOnly && !penMode)

  // Share the active editor via a module store, for AppDnd (app-level DndContext) to use on body drops.
  // AppDnd is a route parent and can't see pageId, so pageId is stored too (for the self-drop no-op).
  useEffect(() => {
    // A locked (read-only) body takes no sidebar drops: the server would discard the edit.
    if (isDoc && editor && pageId && !lockReadOnly) {
      setActiveEditor({ editor, pageId })
      return () => setActiveEditor(null)
    }
    return
  }, [isDoc, editor, pageId, lockReadOnly])
  // Button blocks run only in an editor whose page is known (docs/adr/2244-*), locked or not.
  useEffect(() => (editor && pageId ? registerPageEditor(editor, pageId) : undefined), [editor, pageId])

  // Setting "Spell check" — sets the spellcheck attribute directly on the editor's contenteditable.
  // (Applied to the DOM to avoid touching CollabEditor options. ProseMirror only manages attributes it set itself.)
  useEffect(() => {
    const el = editor?.domElement
    if (!el) return
    el.setAttribute('spellcheck', prefs.spellcheck ? 'true' : 'false')
  }, [editor, prefs.spellcheck, penMode])

  const focusEditor = () => {
    const el = bodyRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')
    el?.focus()
  }

  // Comment badge click → open the right panel (comments section) and scroll to that block.
  const openComments = useCallback((blockId: string) => {
    requestPanelSection('comments')
    revealBlock(blockId)
    const el = bodyRef.current?.querySelector(`[data-id="${blockId}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [])

  // `?thread=<id>` (Threads view, Later list): open the comments panel at that thread card, and the body at the
  // paragraph it was written on, once the body is here in full. A deleted one is said, not passed over.
  const threadParam = searchParams.get('thread')
  const bodySynced = collab.synced && collab.schemaNeeds === undefined
  const [arriving, setArriving] = useState<{ pageId: string; blockId: string } | null>(null)
  useEffect(() => {
    if (!arriving || !editor || !bodySynced || arriving.pageId !== page?.id) return
    // the synced document reaches the editor view a moment later (as in comments/useBlockTexts.ts)
    const timer = window.setTimeout(() => {
      setArriving(null)
      if (!goToBlock(arriving.blockId, 'auto')) sayBlockGone()
    }, 500)
    return () => window.clearTimeout(timer)
  }, [arriving, editor, bodySynced, page?.id])
  useEffect(() => {
    if (!threadParam || !page) return
    requestPanelSection('comments')
    let tries = 0
    let timer = 0
    const find = () => {
      const card = [...document.querySelectorAll<HTMLElement>(`[data-thread-id="${CSS.escape(threadParam)}"]`)].find(
        (el) => el.offsetParent !== null,
      )
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' })
        card.classList.add('nd-block-flash')
        window.setTimeout(() => card.classList.remove('nd-block-flash'), 1600)
        if (card.dataset.blockId) setArriving({ pageId: page.id, blockId: card.dataset.blockId })
        const next = new URLSearchParams(searchParams)
        next.delete('thread')
        setSearchParams(next, { replace: true })
      } else if (++tries < 30) timer = window.setTimeout(find, 100)
    }
    timer = window.setTimeout(find, 50)
    return () => window.clearTimeout(timer)
  }, [threadParam, page, searchParams, setSearchParams])

  return (
    // a folder is a list, on the ground of the other lists; the rest is a sheet (and only a doc has handwriting)
    <div className={`flex h-full min-h-0 flex-col ${page?.kind === 'folder' ? 'nd-ground' : ''}`}>
      {/* Top bar */}
      <header className="nd-bar nd-screen-bar flex h-12 shrink-0 items-center gap-1 pl-3 pr-14 sm:gap-2">
        <SidebarButton title={tr('page.toggleSidebarHint', { shortcut: shortcutLabel('app.toggleSidebar') ?? '' })} />
        <NavButtons />
        <div className="flex min-w-0 flex-1 items-center gap-1">
          {page && wsId && (
            // On a phone the title stands right under the bar: its name comes up here once that one has gone by.
            <Breadcrumb wsId={wsId} page={page} pages={pages.data ?? []} hideName={isPhone && titleInSight} />
          )}
          {/* About the page, so beside its name; on a phone in the ⋯ menu */}
          {page && !guest && !isPhone && (
            <button
              type="button"
              onClick={() => toggleBookmark.mutate(page)}
              aria-pressed={isBookmarked}
              aria-label={isBookmarked ? tr('page.unbookmark') : tr('page.bookmark')}
              aria-keyshortcuts={ariaKeys('page.toggleFavorite')}
              title={withShortcut(isBookmarked ? tr('page.unbookmark') : tr('page.bookmark'), 'page.toggleFavorite')}
              className={`nd-icon-btn ${isBookmarked ? 'text-amber-500!' : ''}`}
            >
              <StarIcon size={16} fill={isBookmarked ? 'currentColor' : 'none'} />
            </button>
          )}
        </div>
        {/* Kept in the bar: presence, share, the right panel, ⋯, and the bell for everything (AppLayout, fixed in the
            pr-14 slot). On a phone all but ⋯ and the bell are in the ⋯ menu. */}
        {page && rowOf && wsId && <RowClaimButton wsId={wsId} rowId={page.id} collectionId={rowOf} />}
        <div className="hidden sm:contents">
          {(isDoc || isCanvas) && <OnlineUsers users={collab.users} statuses={memberStatuses} />}
        </div>
        {(isDoc || isCanvas) && (
          <span className="flex shrink-0 px-1 empty:hidden">
            <StatusDot status={collab.status} />
          </span>
        )}
        {page && canShare && !isPhone && (
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            aria-label={tr('page.shareToWeb')}
            title={isShared ? tr('page.sharedToWeb') : tr('page.shareToWeb')}
            className={`nd-icon-btn ${isShared ? 'text-accent!' : ''}`}
          >
            {/* Same globe whether shared or not — accent color + small dot while shared */}
            <span className="relative block">
              <GlobeIcon size={18} />
              {isShared && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-accent" />}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={toggleRight}
          aria-label={tr('page.togglePanel')}
          aria-pressed={rightOpen}
          aria-keyshortcuts={ariaKeys('page.toggleRightPanel')}
          title={withShortcut(tr('page.rightPanel'), 'page.toggleRightPanel')}
          className={`nd-icon-btn max-sm:hidden! ${rightOpen ? 'bg-active! text-ink!' : ''}`}
        >
          <PanelRightIcon size={18} />
        </button>
        {page && wsId && (
          <PageHeaderMenu
            wsId={wsId}
            page={page}
            editor={isDoc ? editor : null}
            badge={(isLocked && !guest) || following}
            readOnly={lockReadOnly}
            locked={isLocked}
            onPrint={canPrint ? print : undefined}
            onShare={() => setShareOpen(true)}
            onLock={() => setLockOpen(true)}
            first={[
              ...(isPhone
                ? [
                    {
                      id: 'panel',
                      label: rightOpen ? tr('page.closeRightPanel') : tr('page.openRightPanel'),
                      icon: <PanelRightIcon size={16} />,
                      onSelect: toggleRight,
                    },
                    ...(guest
                      ? []
                      : [
                          {
                            id: 'star',
                            label: isBookmarked ? tr('page.unbookmark') : tr('page.bookmark'),
                            icon: <StarIcon size={16} fill={isBookmarked ? 'currentColor' : 'none'} />,
                            onSelect: () => toggleBookmark.mutate(page),
                          },
                        ]),
                  ]
                : []),
              ...(canPen && hasPen ? [penItem] : []),
              ...(rowOf
                ? [{ id: 'row-history', label: tr('rowHistory.open'), icon: <HistoryIcon size={16} />, onSelect: () => setRowHistoryOpen(true), testId: 'row-history-item' }]
                : []),
            ]}
            tools={[
              // "Add cover / icon" over the title and the buttons on the cover come up under a pointer only
              noHover && !lockReadOnly
                ? [
                    ...(page.kind !== 'folder' && !page.icon
                      ? [{ id: 'icon', label: tr('page.addIcon'), icon: <KindIcon kind={page.kind} size={16} />, onSelect: () => askPageHead('icon') }]
                      : []),
                    {
                      id: 'cover',
                      label: tr(page.coverUrl ? 'cover.changeMenu' : 'cover.add'),
                      icon: <ImageIcon size={16} />,
                      onSelect: () => askPageHead('cover'),
                    },
                    ...(page.coverUrl
                      ? [{ id: 'removeCover', label: tr('cover.removeMenu'), icon: <XIcon size={16} />, onSelect: () => askPageHead('removeCover') }]
                      : []),
                  ]
                : [],
              [
                ...(canPen && !hasPen ? [penItem] : []),
                ...(guest
                  ? []
                  : [
                      {
                        id: 'follow',
                        label: tr('follow.button'),
                        icon: <BellIcon size={16} />,
                        checked: following,
                        onSelect: () => setFollowOpen(true),
                        testId: 'page-follow-button',
                      },
                      {
                        id: 'later',
                        label: tr('later.save'),
                        icon: <ClockIcon size={16} />,
                        onSelect: () => setLaterOpen(true),
                        testId: 'page-later-button',
                      },
                    ]),
                ...(canPresent
                  ? [{ id: 'present', label: tr('present.menu'), icon: <PresentIcon size={16} />, onSelect: present, testId: 'page-present-button' }]
                  : []),
              ],
              [
                ...(canSplit
                  ? [{ id: 'split', label: tr('split.menu'), icon: <SplitIcon size={16} />, onSelect: () => setSplitOpen(true), testId: 'page-split-button' }]
                  : []),
                ...(canVerify
                  ? [
                      {
                        id: 'verify',
                        label: tr('pageVerify.menu'),
                        icon: <VerifiedIcon size={16} />,
                        onSelect: () => setVerifyOpen(true),
                        testId: 'page-verify-button',
                      },
                    ]
                  : []),
                ...(canAgentView
                  ? [
                      {
                        id: 'agentView',
                        label: tr('agentView.menu'),
                        icon: <TextSearchIcon size={16} />,
                        onSelect: () => setAgentViewOpen(true),
                        testId: 'page-agent-view-button',
                      },
                    ]
                  : []),
              ],
            ]}
            footer={
              isPhone && (isDoc || isCanvas) && collab.users.length > 0 ? (
                <>
                  <div role="separator" className="nd-menu-sep" />
                  <div className="flex items-center gap-2 px-2 py-1 text-xs text-sub">
                    <OnlineUsers users={collab.users} statuses={memberStatuses} />
                    <span>{tr('page.onlineCount', { count: collab.users.length })}</span>
                  </div>
                </>
              ) : null
            }
          />
        )}
      </header>

      {/* Body + right panel */}
      <div className="flex min-h-0 flex-1">
        {/* Non-scrolling wrapper — pins the word-count status line to the body's bottom right */}
        <div className="relative flex min-h-0 min-w-0 flex-1">
        <div ref={bodyRef} className="nd-under-bar relative min-h-0 flex-1 overflow-y-auto">
          {dropActive && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2 rounded-full border border-accent/40 bg-app px-3 py-1 text-xs text-accent shadow-sm">
              {tr('page.dropHint')}
            </div>
          )}
          {!me.data || (!page && (pages.isFetching || askingForPage)) ? (
            <div className="nd-fade flex justify-center py-16">
              <Spinner size={24} />
            </div>
          ) : !page ? (
            <div className="mx-auto max-w-4xl px-6 py-16 text-center text-sub">
              {tr('page.notFound')}
            </div>
          ) : page.kind === 'folder' ? (
            // Keyed wrapper — nd-enter replays on every page change.
            <div key={page.id} className="nd-enter">
              <div className="group/page mx-auto max-w-4xl px-4 pt-4 sm:px-6">
                <PageCover wsId={wsId ?? ''} page={page} readOnly={lockReadOnly} />
                {lockBanner}
              </div>
              <FolderView wsId={wsId ?? ''} page={page} />
            </div>
          ) : page.kind === 'collection' ? (
            // Key only on the wrapper — giving siblings the same key confuses React's keyed diff and
            // leaves old elements in the DOM in production builds (the cause of the stacked-title bug).
            // The wrapper spans the pane and is a size container: wide views (board, table) scroll
            // from the pane's left edge to its right edge while their content starts on the column
            // (nd-coll-page / nd-wide-scroll in index.css, docs/adr/1321-*). Full width (the page's
            // own setting, or the device's "Line width: Full") drops the column's max width, as on docs.
            <div key={page.id} className="nd-enter @container">
              <div
                className={`group/page nd-coll-page mx-auto pb-6 pt-2 sm:pb-10 sm:pt-6 ${
                  page.fullWidth || prefs.lineWidth === LINE_WIDTH_FULL ? 'max-w-none px-4 sm:px-10' : 'max-w-5xl px-4 sm:px-6'
                }`}
              >
                <PageHeading
                  wsId={wsId ?? ''}
                  page={page}
                  onCommit={(t) => {
                    if (pageId) updatePage.mutate({ id: pageId, input: { title: t } })
                  }}
                  onEnter={() => {}}
                  readOnly={lockReadOnly}
                  banner={lockBanner}
                  compact
                />
                {!guest && <VerifyBadge pageId={page.id} onOpen={() => setVerifyOpen(true)} />}
                <Suspense fallback={viewFallback}>
                  {/* guests too: CollectionView leaves out what is for members (docs/adr/2146-*) */}
                  <CollectionView wsId={wsId ?? ''} pageId={page.id} readOnly={lockReadOnly} mayVote={lockData?.canComment !== false} />
                </Suspense>
              </div>
            </div>
          ) : page.kind === 'canvas' ? (
            <div key={page.id} className="nd-enter flex h-full flex-col">
              <div className="group/page shrink-0 px-4 pt-3 sm:px-6">
                <PageHeading
                  wsId={wsId ?? ''}
                  page={page}
                  onCommit={(t) => {
                    if (pageId) updatePage.mutate({ id: pageId, input: { title: t } })
                  }}
                  onEnter={() => {}}
                  readOnly={lockReadOnly}
                  banner={lockBanner}
                  compact
                />
              </div>
              <div className="min-h-0 flex-1">
                <Suspense fallback={viewFallback}>
                  <CanvasView
                    pageId={page.id}
                    wsId={wsId ?? ''}
                    me={me.data}
                    title={page.title}
                    onCollabChange={handleCollab}
                    readOnly={lockReadOnly}
                  />
                </Suspense>
              </div>
            </div>
          ) : (
            // Key only on the wrapper (EditorDropZone) — giving siblings the same key confuses React's keyed
            // diff and leaves old elements in the DOM (the cause of the stacked-title bug).
            // The per-page "Full width" wins; otherwise follow the per-device "Line width" setting (0 = full width).
            <EditorDropZone
              key={page.id}
              fullWidth={page.fullWidth || prefs.lineWidth === LINE_WIDTH_FULL}
              textWidth={prefs.lineWidth}
              columnRef={inkColumnRef}
              pen={penMode}
            >
              {/* nd-doc-head: same side inset as the editor's block-handle gutter, so cover, icon,
                  title and notices start on the body text's line (index.css). */}
              <div className="nd-doc-head">
                <PageHeading
                  wsId={wsId ?? ''}
                  page={page}
                  onCommit={(t) => {
                    if (pageId) updatePage.mutate({ id: pageId, input: { title: t } })
                  }}
                  onEnter={focusEditor}
                  readOnly={lockReadOnly}
                  banner={lockBanner}
                  pen={penMode}
                />
                <RowProperties wsId={wsId ?? ''} page={page} readOnly={lockReadOnly} mayVote={lockData?.canComment !== false} />
                {!guest && <VerifyBadge pageId={page.id} onOpen={() => setVerifyOpen(true)} />}
                <PageProvenanceBadge pageId={page.id} />
                <SuspiciousNotice pageId={page.id} />
                <LargePageNotice pageId={page.id} />
                {!guest && <SuggestionsNotice pageId={page.id} />}
              </div>
              <CollabEditor
                pageId={page.id}
                wsId={wsId ?? ''}
                me={me.data}
                title={page.title}
                onCollabChange={handleCollab}
                onEditorReady={handleEditorReady}
                readOnly={penMode || lockReadOnly}
                penMode={penMode}
              />
            </EditorDropZone>
          )}
        </div>

        {isDoc && editor && prefs.wordCount && <WordCount key={`wc:${page?.id}`} editor={editor} />}
        {isDoc && editor && page && prefs.miniToc && !isPhone && (
          <MiniToc key={`toc:${page.id}`} editor={editor} containerRef={bodyRef} columnRef={inkColumnRef} />
        )}
        </div>

        {wsId && prefs.linkPreview && !guest && <LinkPreview wsId={wsId} containerRef={bodyRef} />}

        {isDoc && page && penMode && (
          // Own key namespace: HeadingFolds below is a sibling keyed by page.id, and two siblings with
          // one key made React lose the old layer on a page change (its SVG and toolbar stayed on
          // screen over the next page, docs/adr/1340-*).
          <InkLayer
            key={`ink:${page.id}`}
            pageId={page.id}
            columnRef={inkColumnRef}
            containerRef={bodyRef}
            onClose={() => setPen(null)}
          />
        )}

        {isDoc && page && editor && (
          <HeadingFolds key={`folds:${page.id}`} editor={editor} pageId={page.id} containerRef={bodyRef} disabled={penMode} />
        )}

        {isDoc && page && !guest && (
          // suggested edits and agent claims next to section headings (docs/adr/1530-*, 1535-*)
          <SectionMarkers key={`marks:${page.id}`} pageId={page.id} editor={editor} containerRef={bodyRef} />
        )}

        {isDoc && page && (
          <CommentBadges
            pageId={page.id}
            editor={editor}
            containerRef={bodyRef}
            onOpen={openComments}
          />
        )}

        {page && rightOpen && (
          <RightPanel
            open={rightOpen}
            onClose={toggleRight}
            wsId={wsId ?? ''}
            page={page}
            editor={isDoc ? editor : null}
            onOpenSearch={openSearch}
            readOnly={lockReadOnly}
            guest={guest}
            canComment={lockData ? lockData.canComment : !guest}
            bodySynced={bodySynced}
          />
        )}
      </div>

      {page && canShare && (
        <ShareModal open={shareOpen} onClose={() => setShareOpen(false)} page={page} />
      )}
      {page && wsId && rowOf && (
        <RowPageHistory key={page.id} open={rowHistoryOpen} onClose={() => setRowHistoryOpen(false)} wsId={wsId} rowId={page.id} collectionId={rowOf} readOnly={lockReadOnly} />
      )}
      {page && wsId && lockOpen && !guest && (
        <PageLockModal open={lockOpen} onClose={() => setLockOpen(false)} wsId={wsId} page={page} />
      )}
      {page && wsId && splitOpen && page.kind === 'doc' && !guest && (
        <SplitPageModal open={splitOpen} onClose={() => setSplitOpen(false)} wsId={wsId} page={page} />
      )}
      {page && laterOpen && !guest && (
        <LaterModal open={laterOpen} onClose={() => setLaterOpen(false)} target={{ kind: 'page', pageId: page.id }} />
      )}
      {page && wsId && verifyOpen && !guest && (
        <VerifyModal
          key={`verify:${page.id}`}
          open={verifyOpen}
          onClose={() => setVerifyOpen(false)}
          pageId={page.id}
          onOpenList={() => {
            setVerifyOpen(false)
            setVerifiedListOpen(true)
          }}
        />
      )}
      {wsId && verifiedListOpen && !guest && (
        <VerifiedListModal key="verified-list" open={verifiedListOpen} onClose={() => setVerifiedListOpen(false)} wsId={wsId} />
      )}
      {page && slides && (
        // own key namespace, like the ink layer (docs/adr/1340-*): slides of one page never outlive it
        <Presentation
          key={`pres:${page.id}`}
          title={page.title}
          icon={page.icon && !page.icon.startsWith('/') ? page.icon : undefined}
          blocks={slides}
          onClose={() => setSlides(null)}
        />
      )}
      {page && wsId && isDoc && !guest && (
        <AgentView key={`agent:${page.id}`} pageId={page.id} wsId={wsId} open={agentViewOpen} onClose={() => setAgentViewOpen(false)} />
      )}
      {rowPeek && rowPeek.wsId === wsId && (
        <Suspense fallback={null}>
          <RowPeek key={rowPeek.rowId} target={rowPeek} />
        </Suspense>
      )}
      {page && followOpen && !guest && (
        <Modal open={followOpen} onClose={() => setFollowOpen(false)} title={tr('follow.button')}>
          <PageFollowPanel pageId={page.id} />
        </Modal>
      )}
    </div>
  )
}
